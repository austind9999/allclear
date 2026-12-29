# Deploying Allclear

This guide covers the three things a deployment may build: the **web app** (a PWA served from any
static host behind a reverse proxy), the **native apps** for iOS and Android (Capacitor), and the
optional **push relay**. Every example uses invented names (`zabbix.example.com`, `KXYZ`);
the bundle id the repository ships with, `com.austind9999.allclear`, is a real one - replace it
along with the rest.

Contents

1. [Web build](#1-web-build)
2. [iOS and Android with Capacitor](#2-ios-and-android-with-capacitor)
3. [Internal distribution](#3-internal-distribution)
4. [The push relay](#4-the-push-relay)
5. [Security notes](#5-security-notes)

---

## 1. Web build

```sh
corepack enable          # once; picks the pnpm version from package.json
pnpm install --frozen-lockfile
pnpm build               # web assets -> apps/mobile/dist, relay -> services/push-relay/dist
```

`apps/mobile/dist` is a plain static site (HTML, JS, CSS, the PWA manifest and a service worker).
Serve it from any web server over **HTTPS**; the service worker, the install prompt and the keychain
plugins all refuse plain HTTP.

### Why a reverse proxy is required

Zabbix sends no CORS headers, so a page served from `https://allclear.example.com` cannot call
`https://zabbix.example.com/api_jsonrpc.php` directly. The web build therefore posts to
`/zabbix-proxy/api_jsonrpc.php` on **its own origin** and expects the web server to forward that path
to Zabbix. The prefix is `/zabbix-proxy` by default and can be changed at build time with
`VITE_ZABBIX_PROXY_PATH` (see the table in the README).

Native iOS and Android builds call the Zabbix server directly through the native HTTP layer and do
not need this.

### Build-time variables

Put these in `apps/mobile/.env.production` (or export them) before `pnpm build`:

| Variable                   | Purpose                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `VITE_ZABBIX_PROXY_PATH`   | Prefix your reverse proxy forwards to Zabbix. Default `/zabbix-proxy`.                   |
| `VITE_PUSH_RELAY_URL`      | Base URL of your push relay, e.g. `https://push.example.com`. Unset = no push.           |
| `VITE_ZABBIX_PROXY_TARGET` | **Development only.** The Zabbix server the Vite dev server forwards `/zabbix-proxy` to. |

### nginx example

```nginx
server {
    listen 443 ssl http2;
    server_name allclear.example.com;

    ssl_certificate     /etc/letsencrypt/live/allclear.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/allclear.example.com/privkey.pem;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    root /var/www/allclear;          # contents of apps/mobile/dist
    index index.html;

    # Single-page app: unknown paths fall back to index.html.
    location / {
        try_files $uri $uri/ /index.html;
    }

    # Hashed assets can be cached for a long time; the service worker handles updates.
    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }

    # Forward ONLY the JSON-RPC endpoint to Zabbix. Nothing else on the Zabbix
    # frontend is reachable through this host.
    location = /zabbix-proxy/api_jsonrpc.php {
        proxy_pass https://zabbix.example.com/api_jsonrpc.php;
        proxy_http_version 1.1;

        proxy_set_header Host zabbix.example.com;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_pass_request_headers on;   # keeps Authorization: Bearer (Zabbix 7.x)

        # Upstream TLS: send SNI and verify the Zabbix certificate.
        proxy_ssl_server_name on;
        proxy_ssl_verify on;
        proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;

        proxy_read_timeout 60s;
        proxy_buffering off;
        add_header Cache-Control "no-store" always;
    }
}

server {
    listen 80;
    server_name allclear.example.com;
    return 301 https://$host$request_uri;
}
```

TLS notes:

- If Zabbix is behind a private CA, point `proxy_ssl_trusted_certificate` at that CA bundle rather
  than turning verification off. `proxy_ssl_verify off` should only ever appear on a lab box.
- If Zabbix and Allclear share a host you can `proxy_pass http://127.0.0.1:8080/api_jsonrpc.php`
  and drop the `proxy_ssl_*` lines; the browser leg is still TLS.
- The app never uses cookies. Authentication travels either in the JSON body (`auth`, Zabbix 6.0)
  or in the `Authorization: Bearer` header (7.x), so the proxy must pass request headers unchanged.
- The Caddy equivalent is two lines:
  `handle_path /zabbix-proxy/* { reverse_proxy https://zabbix.example.com }` plus a `file_server`
  with `try_files {path} /index.html`.

### Verifying

1. Open `https://allclear.example.com` and tap **Try it with sample data** - the demo mode needs no
   server and proves the static hosting works.
2. Sign out, then sign in with your Zabbix URL and account. In the browser dev tools the requests
   should go to `/zabbix-proxy/api_jsonrpc.php` and return `200` with a JSON-RPC body. A CORS error
   or a `404` means the proxy rule is missing or the prefix does not match `VITE_ZABBIX_PROXY_PATH`.

---

## 2. iOS and Android with Capacitor

This section is written for **Capacitor 8**, the major the app depends on (`@capacitor/core` and
`@capacitor/cli` 8.x in `apps/mobile/package.json`). The `cap add` templates differ between majors,
so do not follow a Capacitor 6 or 7 guide alongside it.

Prerequisites, from Capacitor 8's own support policy:

| Need                  | Version                                                                          |
| --------------------- | -------------------------------------------------------------------------------- |
| Node                  | **22 or newer** - the Capacitor CLI requires it (the web build and CI run on 20) |
| Xcode (iOS)           | **26.0 or newer**, on a Mac                                                      |
| Android Studio        | **2025.2.1 or newer**; it installs the matching JDK                              |
| Minimum iOS device    | iOS 15                                                                           |
| Minimum Android level | Android 7.0 (API 24)                                                             |

You also need an Apple Developer Program membership for iOS distribution and a Firebase project if
you want Android push. Capacitor 8 uses **Swift Package Manager** for the iOS dependencies by
default; CocoaPods is still available as an option on `cap add ios` if your team needs it - check
the Capacitor documentation for the current flag.

### 2.1 Change the bundle id first

`apps/mobile/capacitor.config.ts` ships with `appId: 'com.austind9999.allclear'`. Change it to an
id you own (for example `com.kxyz.allclear`) **before** you add the native projects; changing it
afterwards means editing the Xcode project and the Android `applicationId` by hand - `cap sync`
does not rewrite either, only `cap add` reads `appId`. The same id is the APNs
topic (`APNS_BUNDLE_ID` on the relay) and the Firebase Android package name.

### 2.2 Add and sync the native projects

```sh
pnpm build                                            # web assets -> apps/mobile/dist
pnpm --filter @allclear/mobile exec cap add ios       # once; creates apps/mobile/ios
pnpm --filter @allclear/mobile exec cap add android   # once; creates apps/mobile/android
pnpm --filter @allclear/mobile exec cap sync          # after EVERY web build
pnpm --filter @allclear/mobile exec cap open ios      # Xcode
pnpm --filter @allclear/mobile exec cap open android  # Android Studio
```

`cap sync` copies `dist/` into both native projects and installs the Capacitor plugins (push,
secure storage, biometrics, local notifications, preferences). Commit the generated `ios/` and
`android/` folders; the build outputs inside them are already git-ignored.

### 2.3 iOS

**Signing.** In Xcode select the `App` target, then _Signing & Capabilities_. Pick your team and let
Xcode manage signing for development. For distribution create an App Store Connect record with the
same bundle id.

**Capabilities.** Add these with the `+ Capability` button:

| Capability                    | Setting                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Push Notifications            | on                                                                                                                  |
| Background Modes              | tick **Remote notifications**                                                                                       |
| Time Sensitive Notifications  | **on** - lets a new Disaster problem break through Focus modes and notification summaries. No Apple approval needed |
| Critical Alerts (entitlement) | **not available for this app** - see below                                                                          |

**Time Sensitive.** `com.apple.developer.usernotifications.time-sensitive` is in
`App/App.entitlements` and needs no request to Apple - Xcode enables the capability on the App ID
during a signed build. It is what makes the relay's `interruption-level: time-sensitive` mean
anything: without it iOS downgrades those pushes to `active` and a Focus mode swallows them. The
relay asks for the level on a **new Disaster problem** and nothing else, so High, every lower
severity, and every recovery or update still respect Focus. Widening or narrowing that is one
function - `interruptionLevel()` in `services/push-relay/src/severity.ts` - and needs a relay
redeploy but no app change.

Time Sensitive does **not** override the ring/silent switch or the volume. Only Critical Alerts do.

**Critical Alerts were granted on 2026-11-20**, at the third request. Apple had refused twice (2026-09-08,
and again on 2026-09-13 under the Public Safety category): the API is reserved for apps that can
_enforce_ a medical, home-security or public-safety use, and severity alone did not - nothing
stopped an administrator labelling a disk-space warning "Disaster".

Since 2026-10-31 the relay enforces a narrower rule, so a third application argues from behaviour
rather than from wording. `critical` needs three things at once:

1. a **new Disaster problem** (`severity.ts`), and
2. an event from a host group named in **`EAS_HOST_GROUPS`** (`eas.ts`) - the transmitter groups
   that carry the Emergency Alert System, and
3. **`APNS_CRITICAL=true`**.

Any Disaster outside those groups stays Time Sensitive: it pierces a Focus, it never rings a
silenced phone. Group membership is set in Zabbix and the list of groups that count is set in the
relay's environment, so neither can be widened from inside the app. An empty or unset
`EAS_HOST_GROUPS` qualifies nothing, which means a misconfigured relay is quieter rather than
louder. Whole names only - `Transmitters` does not match `Transmitters - decommissioned`.

Both halves are now in place: the app build carries
`com.apple.developer.usernotifications.critical-alerts` from 1.0.16, and the relay sends the
critical sound when `APNS_CRITICAL=true`. Neither alone rings anything.

Three further things have to be true on the device, and none of them are code:

- **`RELAY_VISIBLE_ALERTS=true`.** The critical _sound_ only exists on a visible alert. Without it
  `APNS_CRITICAL` has no effect at all.
- **The phone authorised critical alerts.** `AppDelegate` asks for `.criticalAlert` alongside
  alert/badge/sound at launch, from 1.0.18. iOS prompts once per install and will not extend an
  existing grant, so **an install that answered the notification prompt before 1.0.18 has to be
  deleted and reinstalled**. The switch under Settings > Notifications > Allclear does not appear
  until the app has actually requested the authorization, and there is no way to request it again
  for an install that has already answered - which is why it was missing after 1.0.16 and 1.0.17.

  Those two builds made the request through a Capacitor plugin declared in the app target, and it
  was never reached: the bridge did not discover an app-local `CAPBridgedPlugin`, and the
  JavaScript side saw only a rejected promise it was swallowing. Doing it in `AppDelegate` depends
  on nothing but UIKit.

- **The severity switch for Disaster is on** in the app, as it has always been.

**Verified end to end on 2026-11-20**, on a phone that was both muted and in a Focus. Two
synthetic events through `/notify`, identical but for their `groups`: the one on the EAS
transmitter group arrived labelled CRITICAL and sounded; the one on `Printers & copiers` arrived
labelled TIME SENSITIVE and stayed silent. Re-run that pair after any change to `EAS_HOST_GROUPS`,
the Zabbix group's membership or its name - the negative case is the one that matters, and a
rename fails closed without saying so.

The grant describes one use - a new Disaster on the EAS transmitter groups. Pointing
`EAS_HOST_GROUPS` at a wider set of groups is what would make that untrue, and is a decision about
the grant rather than about configuration.

To ring a muted phone anyway, the supported routes are outside this app: put Allclear in the
_Allowed Apps_ list of the on-call Focus, wear an Apple Watch (it taps the wrist regardless of the
mute switch), or add a Zabbix escalation step that places a call or SMS through a telephony
provider from a contact with **Emergency Bypass** enabled. The last of those is the only way to
break the mute switch that Apple leaves under the user's own control, and it escalates - a page
nobody acknowledges becomes a phone call.

**Info.plist.** Add the Face ID usage string, or the app will crash on the first biometric prompt:

```xml
<key>NSFaceIDUsageDescription</key>
<string>Allclear uses Face ID to unlock your Zabbix session.</string>
```

**APNs key.** In the developer account go to _Certificates, Identifiers & Profiles → Keys_, create a
key with _Apple Push Notifications service (APNs)_ enabled and download the `.p8` file - Apple lets
you download it exactly once. Note the **Key ID** and your **Team ID**; the relay needs all three
(section 4). One key serves every app in the team, sandbox and production alike.

**Build.** Product → Archive, then distribute to TestFlight or export for Apple Business Manager
(section 3).

### 2.4 Android

**Firebase.** Create a Firebase project, add an Android app with your `applicationId`, download
`google-services.json` and place it at `apps/mobile/android/app/google-services.json`. Capacitor's
`cap add android` template declares the `com.google.gms:google-services` classpath in the project
`build.gradle` and applies the plugin from `app/build.gradle` **only when that file is present**, so
dropping the JSON in is normally all it takes. If push registration fails, check the Gradle build log
for the "google-services.json not found" message - that means the file is missing or in the wrong
folder.

**Notification channels.** Android delivers notifications through channels the user controls. The
app creates three on first launch - `allclear-disaster`, `allclear-high`, `allclear-default` - and
picks the one matching the severity when it raises a notification for a data-only push; with
`RELAY_VISIBLE_ALERTS=true` the relay chooses the channel instead. Either way messages go out at
FCM high priority so the device wakes. If a user turns one of Allclear's channels down to silent in
Android settings, the app cannot raise it again - point them to _Settings → Apps → Allclear →
Notifications_. An app the user **force-stops** there receives no data messages at all until it is
opened again.

**Signing.** Build → Generate Signed Bundle / APK. Keep the upload keystore outside the repository
(`*.p12` and `*.jks` are covered by `.gitignore` conventions; do not add exceptions).

**Service account for the relay.** Firebase console → _Project settings → Service accounts →
Generate new private key_. This JSON file is what `FCM_SERVICE_ACCOUNT_PATH` points to.

### 2.5 Everyday release loop

```sh
pnpm build && pnpm --filter @allclear/mobile exec cap sync
```

then archive in Xcode. (This export has no Android project; add one with `cap add android` per
2.4 if you need it, and bump `android/app/build.gradle` alongside the rest.)

The version lives in **three places that must always agree**, and the scheme is `1.0.N` with build
`N`:

| Where                                               | Key                             |
| --------------------------------------------------- | ------------------------------- |
| `apps/mobile/ios/App/App.xcodeproj/project.pbxproj` | `MARKETING_VERSION` = `1.0.N`   |
| `apps/mobile/ios/App/App.xcodeproj/project.pbxproj` | `CURRENT_PROJECT_VERSION` = `N` |
| `apps/mobile/src/config.ts`                         | `APP_VERSION` = `'1.0.N'`       |

Both pbxproj keys appear **twice**, once per build configuration, so that is four lines to edit.
`APP_VERSION` is what the Settings footer renders and is the only copy on the web side - miss it
and TestFlight shows the new build while the app's own footer still reads the old one.
`Info.plist` reads both values from the build settings via `$(MARKETING_VERSION)` and
`$(CURRENT_PROJECT_VERSION)`, so it never needs editing. `apps/mobile/package.json` is **not** part
of the scheme and does not track the app version.

#### TestFlight release notes

Once the upload has finished processing, set the "What to Test" text with:

```sh
export ASC_APP_ID=...        # the app's numeric App Store Connect id
export ASC_KEY_ID=...        # API key id; the .p8 lives at
                             # ~/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8
export ASC_ISSUER_ID=...     # issuer id for that key
scripts/testflight-notes.sh <buildNumber> <notesFile>
```

The values are deliberately not committed. It exits `3` if the build has not arrived yet and `4`
if Apple is still processing it, so waiting for processing is a loop around those two codes - see
the header of the script.

It shells out to `curl` rather than using Node's `fetch`, and that is not an accident: **Node
cannot verify `api.appstoreconnect.apple.com`.** It receives the genuine Apple chain and has
`DigiCert Global Root G3` among its bundled roots - the intermediate's signature even verifies
against that root's public key - but the name comparison fails, so it reports
`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`. `node --use-system-ca` does not help and it is not a proxy;
it reproduces on different machines with the same Node build. `curl` uses the macOS keychain and
works, so Node is used only to sign the JWT, which needs no network.

---

## 3. Internal distribution

Allclear is usually a staff-only app, and you do **not** need a public store listing to run it at
one organisation. All four routes below work; pick by who has to install it.

### 3.1 iOS

**Public App Store.** This is how the reference build ships -
[Allclear Monitoring](https://apps.apple.com/app/allclear-monitoring/id6809243952). Staff install
it by searching the store: no invitations, no device limits, and no 90-day expiry to re-run. The
trade-offs against TestFlight are that every update waits on review, and the listing needs the
full metadata set (copyright, keywords, support URL, screenshots at each required size, and a demo
account under Guideline 2.1(a) if the app cannot be used without a server - see 3.4).

Running both is normal: the store for stable installs, TestFlight for same-day builds.

**TestFlight (fastest, up to 90 days per build).**

1. Archive in Xcode and upload to App Store Connect.
2. App Store Connect → your app → _TestFlight_. Internal testers (App Store Connect users, up to 100) get the build immediately; external testers (up to 10,000, by email or public link) need a
   one-off beta review.
3. Testers install the TestFlight app and accept the invitation. Builds expire after 90 days, so
   plan a rebuild cadence.

**Apple Business Manager - custom apps (recommended for production).**

1. In App Store Connect → _Pricing and Availability_ → set _Availability_ to **Private - custom
   app** and enter your organisation's Apple Business Manager (ABM) _Organization ID_.
2. Submit the build for App Review as usual (private apps are still reviewed; mention in the notes
   that it requires a Zabbix server and give the reviewer the demo account). Put **`demo` /
   `demo`** in _Beta App Review Information_ with the _Sign-in required_ box ticked, and say that
   the **server field is left empty**. Guideline 2.1(a) is rejected without working credentials -
   a demo video or a "tap the sample data button" note is explicitly not accepted.
3. In ABM → _Apps and Books_, buy the required number of licences (free) and assign them to a
   location.
4. Distribute with your MDM (see Intune below) or let users install from the organisation's private
   App Store page.

**Unlisted app.** If you would rather not use ABM, request _Unlisted App Distribution_ through the
form in App Store Connect; the app is then live but only reachable by direct link. Reviewed like any
App Store app.

### 3.2 Android

**Managed Google Play - private apps (recommended).**

1. Sign the release `.aab` with your upload key.
2. In Google Play Console, or directly from the Intune _Managed Google Play_ iframe, choose
   _Private apps_ → _Create_ and upload the bundle. Private apps are visible only to the
   organisations you list; no store review beyond an automated policy scan.
3. Alternatively publish to closed testing tracks for a pilot group.

**Sideloading an APK** works for a handful of test phones; enable _Install unknown apps_ for the
browser or MDM and hand out the APK over a trusted channel. Do not run production on sideloaded
builds - they receive no automatic updates.

### 3.3 Microsoft Intune

**iOS via Apple Business Manager.**

1. Link ABM to Intune: _Tenant administration → Connectors and tokens → Apple VPP tokens_ → upload
   the location token from ABM → _Apps and Books_.
2. Buy the Allclear licences in ABM (custom app) and wait for the sync (or _Sync_ the token in
   Intune).
3. Intune → _Apps → iOS/iPadOS → Add → iOS volume purchase program app_, pick Allclear.
4. Assign as **Required** to the on-call group (silent install on supervised devices) or
   **Available** for the Company Portal.
5. Optional: create an _App configuration policy_ only if you later add managed-configuration keys;
   the current app reads no MDM keys - users type the Zabbix URL once and it is remembered.

**Android via managed Google Play.**

1. _Tenant administration → Connectors and tokens → Managed Google Play_ and link your Google
   account (Android Enterprise enrolment must already be set up for the devices).
2. Intune → _Apps → Android → Add → Managed Google Play app_ → open the iframe → _Private apps_ →
   upload the signed `.aab`, then approve the app.
3. Assign as **Required** or **Available** to the same group; Intune pushes updates when you upload
   a new bundle to the private app listing.

For both platforms, mark the app as **not** subject to app-protection policies that block push
(Allclear has no corporate data of its own; the Zabbix session sits in the OS keychain).

---

### 3.4 App Review and the demo account

Any route through Apple - public App Store, TestFlight external testers, custom app, unlisted - is
reviewed, and Allclear fails that review by default: it needs a Zabbix server, and a reviewer has
none. The 1.0.26 beta was rejected under **Guideline 2.1(a)** for exactly this.

Apple will **not** accept a demo video, nor a note saying "tap the sample data button". It wants
credentials it can type into the sign-in form. So the app accepts the demo account with the server
box left **empty**:

|          |                   |
| -------- | ----------------- |
| Server   | _leave blank_     |
| Username | `demo` (or `ada`) |
| Password | `demo`            |

Every other username still requires a server address, so a real user who forgets one is not quietly
dropped into invented data.

Set it in App Store Connect under _TestFlight → Test Information → Beta App Review Information_,
with **Sign-in required** ticked. `scripts/testflight-review-details.sh` does it from the command
line and leaves your review contact fields alone:

```sh
ASC_APP_ID=... ASC_KEY_ID=... ASC_ISSUER_ID=... \
  scripts/testflight-review-details.sh demo demo notes.txt
```

Put the sign-in steps in the notes file, and say explicitly that the server field stays empty - a
reviewer who types a URL into it will not reach demo mode.

**Push notifications in demo mode** work too, so the reviewer can exercise _Send a test
notification_ rather than take it on trust: the relay registers the demo origin without verifying
it, because that host does not resolve. See `services/push-relay/README.md`.

## 4. The push relay

Zabbix cannot reach APNs or FCM. The relay in `services/push-relay` receives the Allclear webhook
media type from Zabbix and forwards it to the devices each user registered from the app. It has
**no accounts of its own**: a device registration is verified once against the user's own Zabbix
server (`user.checkAuthentication`), and the Zabbix action decides who is notified.

Routes:

| Route                    | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /healthz`           | `{ ok, apns, fcm, zabbixServers, eas, uptimeKuma, build }` - liveness, which platforms are enabled, whether an allowlist is configured, whether Critical Alerts can currently fire, whether the Uptime Kuma backstop is armed and how many monitors sit in each of its two tiers (counts only, never the origins, group names or monitor names - the start-up log prints those), and the running version/commit. Poll it from Zabbix: [`../zabbix/allclear-relay-template.yaml`](../zabbix/allclear-relay-template.yaml) |
| `POST /devices`          | app → relay: `{ deviceToken, platform, zabbixServer, sessionid }` → `200 { registered: true }`, `403` when the server is not allowed or the session does not verify, `429` above 10 registrations/min from one address                                                                                                                                                                                                                                                                                                   |
| `DELETE /devices/:token` | app → relay on sign-out → `204`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /notify`           | Zabbix → relay: webhook body plus header `x-allclear-secret` → `200 { sent, failed }`; `401` bad secret; `429` above 60 requests/min per secret, or above 20 unauthenticated attempts/min from one address                                                                                                                                                                                                                                                                                                               |

### 4.1 Environment variables

| Variable                   | Required    | Default               | Meaning                                                                                                                                                                                                                                                                              |
| -------------------------- | ----------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ALLCLEAR_WEBHOOK_SECRET`  | yes         | -                     | Shared secret (at least 16 characters; `openssl rand -hex 32`). The same value goes into the Zabbix `{$ALLCLEAR.SECRET}` macro.                                                                                                                                                      |
| `PORT`                     | no          | `8080`                | Listen port                                                                                                                                                                                                                                                                          |
| `HOST`                     | no          | `0.0.0.0`             | Listen address                                                                                                                                                                                                                                                                       |
| `ALLOWED_ZABBIX_SERVERS`   | no          | any                   | Comma-separated list of Zabbix origins devices may register for, e.g. `https://zabbix.example.com`. Strongly recommended.                                                                                                                                                            |
| `ALLOW_HTTP_ZABBIX`        | no          | `false`               | Permit `http://` Zabbix servers (lab only - session ids travel in clear)                                                                                                                                                                                                             |
| `STORE_PATH`               | no          | `./data/devices.json` | Where device registrations are kept (JSON file; mount a volume)                                                                                                                                                                                                                      |
| `RELAY_VISIBLE_ALERTS`     | no          | `false`               | `false`: silent, data-only pushes the app re-raises after applying the per-severity switches - never delivered on iOS. `true`: alerts the OS draws itself, with the switches applied by the relay before sending - delivered even when the app is force-quit. Set `true`. See 4.1.1. |
| `LOG_LEVEL`                | no          | `info`                | `fatal` `error` `warn` `info` `debug` `trace` `silent`                                                                                                                                                                                                                               |
| `LOG_PRETTY`               | no          | on unless production  | Human-readable logs                                                                                                                                                                                                                                                                  |
| `NODE_ENV`                 | no          | `development`         | Set `production` in deployments                                                                                                                                                                                                                                                      |
| `APNS_KEY_PATH`            | for iOS     | -                     | Path to the `.p8` key from section 2.3                                                                                                                                                                                                                                               |
| `APNS_KEY_ID`              | for iOS     | -                     | The key's 10-character id                                                                                                                                                                                                                                                            |
| `APNS_TEAM_ID`             | for iOS     | -                     | Your Apple Team ID                                                                                                                                                                                                                                                                   |
| `APNS_BUNDLE_ID`           | for iOS     | -                     | The app's bundle id (APNs topic)                                                                                                                                                                                                                                                     |
| `APNS_PRODUCTION`          | no          | `true`                | `false` targets the APNs sandbox (Xcode debug builds)                                                                                                                                                                                                                                |
| `APNS_CRITICAL`            | no          | `false`               | Send Disaster as a critical alert (needs the entitlement)                                                                                                                                                                                                                            |
| `FCM_SERVICE_ACCOUNT_PATH` | for Android | -                     | Path to the Firebase service-account JSON from section 2.4                                                                                                                                                                                                                           |

If the APNs or FCM variables are missing, that platform is disabled with a warning at start-up;
everything else keeps working. Any _invalid_ value fails start-up with a list of every problem.

#### 4.1.1 Silent or visible notifications

This is the one relay setting with a user-visible trade-off, so decide it before you roll out.

**Default (`RELAY_VISIBLE_ALERTS=false`).** The relay sends a payload the operating system cannot
draw - an APNs background push, or a data-only FCM message. The app wakes, applies the user's
per-severity switches, and raises the notification itself. This is the only configuration in which
the device itself silences a page - and it never happens on iOS, which does not deliver the silent
form to the app at all.

The cost, honestly:

- iOS **throttles** background pushes; in Low Power Mode, on a weak connection, or for an app the
  user rarely opens, a push may arrive minutes late.
- An iOS app the user **force-quit** from the app switcher runs no background handler at all -
  nothing appears until they open Allclear again. Android behaves the same way for an app that was
  **force-stopped** in system settings, though a merely backgrounded app is woken normally.
- **Critical Alerts do not apply on this path**, though not because the entitlement is missing:
  Apple granted it on 2026-11-20 and the build has carried it since 1.0.16 (section 2.3). The
  interruption level is not the obstacle either, being a property of the notification content. What
  only the relay can build is the full-volume _critical sound_, so `APNS_CRITICAL=true` has no
  effect unless `RELAY_VISIBLE_ALERTS=true` as well.
- The iOS build must have **Background Modes → Remote notifications** (section 2.3); without it the
  background push wakes nothing.

**`RELAY_VISIBLE_ALERTS=true`.** The relay puts the text back in the payload and the OS draws the
notification without waking the app: delivery no longer depends on the app running, and Critical
Alerts work. The per-severity switches still apply - the relay evaluates them itself before it
sends - and silencing by time of day is the phone's Focus mode (or, on Android, the notification
channel). There is no in-app quiet-hours setting to disagree with either.

Set `true`. iOS never delivers the silent form to the app, so `false` means no iOS notifications
at all. The relay logs which mode it is in at start-up (`alerts: "silent"` or `"visible"`) and
warns when visible alerts are on. Full detail:
[`services/push-relay/README.md` section 4.2](../services/push-relay/README.md#42-silent-pushes-and-the-delivery-trade-off).

### 4.2 Docker

The image is built from the Dockerfile next to the service (CI builds it on every push without
publishing):

```sh
docker build -t allclear-push-relay services/push-relay
```

Run it with the secrets mounted read-only and a volume for the device store:

```sh
docker run -d --name allclear-relay \
  --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -e NODE_ENV=production \
  -e ALLCLEAR_WEBHOOK_SECRET="$(cat /srv/allclear/secret)" \
  -e ALLOWED_ZABBIX_SERVERS=https://zabbix.example.com \
  -e APNS_KEY_PATH=/keys/AuthKey_ABC123DEFG.p8 \
  -e APNS_KEY_ID=ABC123DEFG \
  -e APNS_TEAM_ID=TEAMID1234 \
  -e APNS_BUNDLE_ID=com.kxyz.allclear \
  -e FCM_SERVICE_ACCOUNT_PATH=/keys/firebase-service-account.json \
  -e STORE_PATH=/data/devices.json \
  -v /srv/allclear/keys:/keys:ro \
  -v /srv/allclear/data:/data \
  allclear-push-relay
```

Or with Compose:

```yaml
services:
  relay:
    build: ./services/push-relay
    restart: unless-stopped
    ports:
      - '127.0.0.1:8080:8080'
    env_file: ./relay.env # never committed; see .gitignore
    environment:
      NODE_ENV: production
      STORE_PATH: /data/devices.json
    volumes:
      - ./keys:/keys:ro
      - relay-data:/data
    healthcheck:
      test: ['CMD', 'wget', '-qO-', 'http://127.0.0.1:8080/healthz']
      interval: 30s
      timeout: 5s
      retries: 3
volumes:
  relay-data:
```

Without Docker: `pnpm build` then `node services/push-relay/dist/server.js` with the same
variables exported (Node 20 or newer).

### 4.3 TLS reverse proxy

Bind the container to localhost and put nginx or Caddy in front with a public certificate; Zabbix
and the phones must reach the relay over HTTPS. The relay sets `trustProxy`, so `X-Forwarded-For`
from your proxy is honoured in the logs.

```nginx
server {
    listen 443 ssl http2;
    server_name push.example.com;
    ssl_certificate     /etc/letsencrypt/live/push.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/push.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        client_max_body_size 64k;   # the relay rejects larger bodies anyway
    }
}
```

Then rebuild the app with `VITE_PUSH_RELAY_URL=https://push.example.com` and import the **Allclear
push** media type into Zabbix with the global macro `{$ALLCLEAR.RELAY_URL}` set to
`https://push.example.com` - the relay's **base URL**, not `/notify`; the webhook script appends the
path itself (see [`ZABBIX.md`](ZABBIX.md#push-media-type-and-action)). Zabbix cannot import actions,
so the trigger action is created in the frontend or through `action.create`; both routes are in
[`../zabbix/README.md`](../zabbix/README.md).

### 4.4 Health check and smoke test

```sh
curl -s https://push.example.com/healthz
# {"ok":true,"apns":true,"fcm":false,
#  "zabbixServers":{"restricted":true,"count":1},
#  "eas":{"critical":true,"groups":2},
#  "build":{"version":"0.1.0","sha":"862a706","startedAt":"..."}}

# A notify with the wrong secret must be rejected:
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://push.example.com/notify \
  -H 'content-type: application/json' -H 'x-allclear-secret: wrong' \
  -d '{"eventid":"1","severity":5,"status":"PROBLEM","recipient":"ada.dawson"}'
# 401
```

Then use **Test** on the **Allclear push** media type in Zabbix, or _Settings → Push notifications →
Send a test notification_ in the app for the on-device part - on a phone it sends a real push to
that device through the relay (`POST /devices/:token/test`), so it also proves the APNs path.

With silent pushes (Android only), a test only reaches the lock screen if the tester's own severity
switch allows it and the app has been opened at least once since install - so test with
the app backgrounded, not force-quit, and check the relay log says `"sent":1` before blaming the
phone.

---

## 5. Security notes

- **Secrets never enter the repository.** `.gitignore` already excludes `*.p8`, `*.p12`,
  `*service-account*.json`, `services/push-relay/keys/`, `.env*` and `*.private.json`. Keep it
  that way; rotate `ALLCLEAR_WEBHOOK_SECRET` if it is ever pasted into a ticket or chat.
- **Restrict who can register.** Set `ALLOWED_ZABBIX_SERVERS` so a stranger cannot use your relay
  with their own Zabbix server, and keep the relay itself behind TLS. The relay is safe to share
  between several Zabbix servers of the same organisation.
- **The demo origin is the one exception.** A registration for `https://zabbix.demo.example` skips
  both the allowlist and session verification, because that host is reserved by RFC 2606 and does
  not resolve - there is nothing to verify against. It exists so App Review (and anyone trying the
  app) can use **Send a test notification** for real. The exposure is bounded: such a device is
  stored under the username `demo@zabbix.demo.example`, which cannot collide with a real Zabbix
  user, and `/notify` still requires `ALLCLEAR_WEBHOOK_SECRET`. All an unauthenticated caller gains
  is the ability to send test pushes to a device token it already holds, which both endpoints rate
  limit. If you would rather not offer it at all, drop `POST /devices` for that origin at your
  reverse proxy.
- **What the relay stores:** device tokens (it needs them to send), the Zabbix server and username
  they belong to, and a **hash** of the session id used to verify the registration. It never sees a
  password and never stores problem contents beyond the in-memory dedupe window.
- **What the relay logs:** the route pattern, status code and timing. The `x-allclear-secret` and
  `Authorization` headers are redacted; device tokens are logged as hashes.
- **Web builds:** forward only `api_jsonrpc.php`, keep `no-store` on that location, and serve
  everything over HTTPS with HSTS. The web build stores the session id in browser storage, which is
  weaker than the mobile keychain; treat the PWA as a convenience for desks, and the native apps as
  the on-call tool.
- **Zabbix side:** the relay does not raise anyone's permissions. Every read and write in the app
  uses the signed-in user's own account; see [`ZABBIX.md`](ZABBIX.md#minimum-permissions) for the
  minimum role and group permissions.
