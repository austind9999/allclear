# Allclear push relay

Zabbix cannot talk to APNs or FCM. The relay is a small Fastify service (Node 20, one Docker
image) that receives the **Allclear push** webhook media type from Zabbix and forwards each alert
to the phones its recipient registered from the Allclear app.

```
Allclear app ──(deviceToken, zabbixServer, sessionid)──▶ POST /devices ──▶ user.checkAuthentication
                                                                             on the user's OWN Zabbix
Zabbix action ──(webhook + x-allclear-secret)───────────▶ POST /notify ───▶ APNs / FCM ──▶ phones
```

Every hostname and person below is invented (`push.example.com`, `zabbix.example.com`,
`ada.dawson`). The Zabbix side (media type, action, macros) is in [`../../zabbix/README.md`](../../zabbix/README.md);
the wider deployment guide is [`../../docs/DEPLOY.md`](../../docs/DEPLOY.md#4-the-push-relay).

## Contents

1. [What it does](#1-what-it-does)
2. [Security model](#2-security-model)
3. [Endpoints](#3-endpoints)
4. [Configuration](#4-configuration)
5. [APNs setup (iOS)](#5-apns-setup-ios)
6. [FCM setup (Android)](#6-fcm-setup-android)
7. [Running](#7-running)
8. [Reverse proxy and TLS](#8-reverse-proxy-and-tls)
9. [Health check](#9-health-check)
10. [Troubleshooting](#10-troubleshooting)
11. [Development](#11-development)

## 1. What it does

1. After a successful sign-in the app calls `POST /devices` with its push token, platform, the
   Zabbix server URL the user typed, and the Zabbix session id it just received.
2. The relay asks **that** Zabbix server `user.checkAuthentication` with the session id. Only when
   Zabbix confirms it does the relay store the device, together with the username Zabbix returned.
   The relay has no accounts, passwords or invitations of its own.
3. A Zabbix action sends a message through the `Allclear push` media type. The media's _Send to_
   is the user's Zabbix username, so the webhook arrives at `POST /notify` with that username as
   `recipient`, plus the event id, severity, status, subject and body.
4. The relay finds every device registered for that username on that Zabbix server and sends one
   **silent** push per device - an APNs background push (`content-available: 1`) or a data-only FCM
   message, both carrying the event id, severity, subject and message. Repeats of the same event
   inside 60 seconds are dropped, and tokens the provider reports as dead are deleted.
5. The app wakes, runs the user's per-severity switches over the payload, and raises the
   notification itself - or stays quiet. Nothing is drawn unless the app decides to
   draw it.

Per-user routing, escalation and de-duplication across groups therefore live in Zabbix; the
per-severity switches live on the phone (and, with visible alerts, in a copy the relay applies
before sending); silencing by time of day is the phone's Focus mode.

A silent push has a cost: it depends on the app being woken, which iOS does not always do promptly
(see [Silent pushes and the delivery trade-off](#42-silent-pushes-and-the-delivery-trade-off)).
Deployments that would rather have a guaranteed page than depend on the app being woken set
`RELAY_VISIBLE_ALERTS=true`, and the relay goes back to sending an alert the OS draws by itself.

## 2. Security model

- **No accounts.** Registration proves that the caller holds a valid session on the Zabbix server
  it names; the relay trusts Zabbix's answer for the username. Nothing to sign up for, nothing to
  leak, no relay-side permission model that could drift from Zabbix.
- **What is stored** (JSON file, `STORE_PATH`, mode `0600`): platform, device token, normalised
  Zabbix server URL, username, user id, a **sha256 of the session id** (so a re-registration can be
  recognised, never re-used), and two timestamps. Never a password, never the session id itself,
  never problem contents beyond the 60-second in-memory de-duplication key.
- **Webhook authentication.** `POST /notify` requires the `x-allclear-secret` header. It is
  compared in constant time and rate-limited to 60 requests per minute per secret. A second bucket
  caps **unauthenticated** attempts at 20 per minute per source address: it is charged before the
  comparison and refunded when the secret matches, so guessing is limited while a correctly
  configured Zabbix server never meets it. Someone holding the secret can make registered phones
  ring; they cannot register or list devices.
- **Registration restrictions.** `ALLOWED_ZABBIX_SERVERS` limits which Zabbix servers devices may
  register against, so a stranger cannot point the relay at their own Zabbix and use your APNs key.
  **One origin is exempt:** `https://zabbix.demo.example`, the placeholder the app's demo mode
  reports. That host is reserved by RFC 2606 and never resolves, so its session cannot be verified
  and the allowlist cannot sensibly cover it; it registers as `demo@zabbix.demo.example`. It exists
  so anyone trying the app - App Review included - can use **Send a test notification** for real.
  All it grants is a rate-limited test push to a token the caller already holds; `/notify` still
  needs the secret.
  Zabbix servers must be `https` unless `ALLOW_HTTP_ZABBIX=true` (lab only - the session id
  travels in the request).
- **Registration rate.** `POST /devices` is capped at 10 requests per minute per source address,
  before the session is verified, so the relay cannot be used to probe Zabbix sessions.
- **Unregister is by token.** `DELETE /devices/:token` needs no other credential: knowing a device
  token lets you unregister only that device, and the app calls it on sign-out.
- **Test push is by token.** `POST /devices/:token/test` pages the device that holds the token
  and no other - the app never sees the webhook secret, so this is the only push it can cause.
  Capped at 5 per minute per token and per address, and filtered by that device's own switches.
- **Logging.** Only the route pattern, status code and timing are logged per request; device
  tokens appear as sha256 hashes; the `x-allclear-secret` and `Authorization` headers are redacted.
  Set `LOG_LEVEL=debug` for more detail, never for secrets.
- **Limits.** Request bodies over 64 KB are rejected; `trustProxy` is on so `X-Forwarded-For`
  from your reverse proxy is honoured in logs; every input is schema-validated before use.

## 3. Endpoints

| Method and path             | Caller  | Auth                       | Success                                                                   |
| --------------------------- | ------- | -------------------------- | ------------------------------------------------------------------------- |
| `GET /healthz`              | anyone  | none                       | `200 {"ok":true,"apns":true,"fcm":false,"zabbixServers":{…},"build":{…}}` |
| `POST /devices`             | the app | a valid Zabbix session id  | `200 {"registered":true}`                                                 |
| `DELETE /devices/:token`    | the app | the token itself           | `204`                                                                     |
| `POST /devices/:token/test` | the app | the token itself           | `200 {"sent":1,"suppressed":false}`                                       |
| `POST /notify`              | Zabbix  | header `x-allclear-secret` | `200 {"sent":1,"failed":0}`                                               |

### `GET /healthz`

```sh
curl -s https://push.example.com/healthz
# {"ok":true,"apns":true,"fcm":true,
#  "zabbixServers":{"restricted":true,"count":1},
#  "build":{"version":"0.1.0","sha":"45e91fe","startedAt":"2026-12-02T20:45:45.325Z"}}
```

`apns` / `fcm` say whether that platform's sender initialised (key file readable, service account
valid). A relay with both `false` starts fine but can only log.

`zabbixServers` reports whether `ALLOWED_ZABBIX_SERVERS` is configured and how many origins it
holds - **never which**, since this endpoint is unauthenticated and the list is the operator's
business. `restricted: false` is the state worth noticing: any Zabbix server may register devices.
It is reported because there was otherwise no way to tell a locked-down relay from an open one
without probing it from outside.

`build` is there so **"is the deployed relay running the current code?" is one request rather than
a trawl through boot logs**:

- `version` comes from the relay's own `package.json`.
- `sha` is the commit the image was built from, or `null` when nobody supplied one. It **cannot**
  be discovered at runtime - the Docker build context is `services/push-relay`, which has no
  `.git` - so it has to be passed in, either as a build argument
  (`docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD) services/push-relay`) or, on a
  platform that builds from a tarball and offers no build arguments, as an `ALLCLEAR_BUILD_SHA`
  environment variable on the deployment. It reports `null` rather than guessing.
- `startedAt` needs no cooperation from the build at all, and answers the question people usually
  mean: a timestamp later than your deploy proves the process actually restarted.

### `POST /devices`

```sh
curl -s -X POST https://push.example.com/devices \
  -H 'content-type: application/json' \
  -d '{
        "deviceToken": "<APNs or FCM token from the phone>",
        "platform": "ios",
        "zabbixServer": "https://zabbix.example.com",
        "sessionid": "<session id returned by user.login>"
      }'
# {"registered":true}
```

| Field          | Rules                                                                                                                                                                                                                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deviceToken`  | 8-4096 characters                                                                                                                                                                                                                                                                                                                  |
| `platform`     | `ios` or `android`                                                                                                                                                                                                                                                                                                                 |
| `zabbixServer` | Absolute URL; `https://host/`, `https://host/zabbix/` and `.../api_jsonrpc.php` all normalise                                                                                                                                                                                                                                      |
| `sessionid`    | 8-4096 characters; sent to `zabbixServer/api_jsonrpc.php` as `user.checkAuthentication` and not stored                                                                                                                                                                                                                             |
| `prefs`        | optional - `{ "notif": { "disaster": true, "high": true, "average": true, "warning": false, "info": false } }`, the per-severity switches the relay applies before sending. A malformed block costs the device its filtering, never its registration. Extra keys (an older build's `quietHours` / `utcOffsetMinutes`) are ignored. |

Errors: `400 invalid_server` (not an absolute http(s) URL), `403 server_not_allowed` (http when
not allowed, or origin not in `ALLOWED_ZABBIX_SERVERS`), `403 invalid_session` (Zabbix rejected
the session - sign in again), `429 rate_limited` (more than 10 registrations a minute from this
address), `502 zabbix_unreachable` (the relay could not reach that Zabbix).
Re-registering the same token refreshes it; a device that switches user is simply re-verified.

### `DELETE /devices/:token`

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE "https://push.example.com/devices/<token>"
# 204
```

Always `204`, whether or not the token was known. The app calls this on sign-out, on switching
account and when the session expires, with a 5-second timeout and failures ignored - signing out
must never wait on the relay.

### `POST /devices/:token/test`

```sh
curl -s -X POST "https://push.example.com/devices/<token>/test" \
  -H 'content-type: application/json' -d '{"severity": 4}'
# {"sent":1,"suppressed":false}
```

The app's **Send a test notification** button. The relay pushes to **that token only**, through
the same path a real alert takes - the device's own severity switches, then APNs/FCM - so a
switched-off severity answers `{"sent":0,"suppressed":true}` rather than a notification. The
payload carries `data.test = "1"`; the app titles it as a test and returns to Settings on tap.

| Field      | Rules                                                                 |
| ---------- | --------------------------------------------------------------------- |
| `:token`   | a registered device token; unknown tokens answer `404 unknown_device` |
| `severity` | optional body field, `0`-`5`; default `5`                             |

Errors: `400 invalid_severity`, `404 unknown_device`, `429 rate_limited` (5 per minute per token
and per source address), `503 platform_not_configured`. A provider reply that the token is dead
removes the device and answers `{"sent":0,"suppressed":false,"removed":true}`.

### `POST /notify`

This is what the Zabbix media type sends. To exercise it by hand:

> **Scope.** `server` decides which devices a notification can reach. Omitting it is supported -
> `zabbix/README.md` tells single-server deployments they may leave `{$ZABBIX.URL}` unset - but the
> relay then falls back to `ALLOWED_ZABBIX_SERVERS`. If neither is set it matches the recipient on
> every registered origin, which is only ever right for a relay serving one Zabbix server: the same
> username on two servers is two different people. Setting either one closes that.

```sh
curl -s -X POST https://push.example.com/notify \
  -H 'content-type: application/json' \
  -H "x-allclear-secret: $ALLCLEAR_WEBHOOK_SECRET" \
  -d '{
        "eventid":   "90001",
        "hostname":  "KXYZ transmitter",
        "severity":  "4",
        "subject":   "High — KXYZ transmitter",
        "message":   "Reflected power above 5 %",
        "status":    "1",
        "recipient": "ada.dawson",
        "server":    "https://zabbix.example.com"
      }'
# {"sent":1,"failed":0}
```

| Field       | Required | Rules                                                                                                                                                                                                                                                                                                   |
| ----------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eventid`   | yes      | 1-64 characters (`{EVENT.ID}`); also the APNs thread/collapse id and the notification id the app reuses (the FCM tag with visible alerts), so problem, update and resolved stack together                                                                                                               |
| `severity`  | yes      | `0`-`5` (`{EVENT.NSEVERITY}`) or a name: Not classified, Information, Warning, Average, High, Disaster                                                                                                                                                                                                  |
| `status`    | yes      | `1` / `PROBLEM`, `0` / `RESOLVED` / `OK` / `RECOVERY`, or `UPDATE`                                                                                                                                                                                                                                      |
| `recipient` | yes      | Zabbix username, compared exactly with what Zabbix returned at registration (`{ALERT.SENDTO}`)                                                                                                                                                                                                          |
| `hostname`  | no       | up to 512 characters; used as the title when `subject` is empty                                                                                                                                                                                                                                         |
| `subject`   | no       | up to 1024 characters - the notification title (`{ALERT.SUBJECT}`); travels in the push `data` so the app can compose the notification                                                                                                                                                                  |
| `message`   | no       | up to 4096 characters - the notification body (`{ALERT.MESSAGE}`); likewise                                                                                                                                                                                                                             |
| `server`    | no       | Zabbix URL (`{$ZABBIX.URL}`); when present only devices registered for that **origin** match, so one relay can serve several servers. When absent the relay scopes to `ALLOWED_ZABBIX_SERVERS`; with no allowlist either, it matches the recipient on **every** registered origin and warns - see below |
| `boardHint` | no       | up to 256 characters; passed through to the app for deep-linking                                                                                                                                                                                                                                        |

Responses: `200 {"sent":n,"failed":m}` (`sent: 0` is still success - the recipient has no
registered phone, or the same event was already delivered inside 60 seconds); `400
invalid_severity` / `invalid_status` / `invalid_server`; `401 unauthorized` (missing or wrong
secret); `429 rate_limited` with a `retry-after` header. The Zabbix media type throws on anything
but 2xx so the alert shows as failed in Zabbix and is retried.

## 4. Configuration

All settings are environment variables, validated once at start-up; every problem is reported in
one list. `.env.example` in this folder is a commented template.

| Variable                   | Required    | Default                         | Meaning                                                                                                                                                                                                                                                                                                                        |
| -------------------------- | ----------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ALLCLEAR_WEBHOOK_SECRET`  | **yes**     | -                               | Shared secret Zabbix sends in `x-allclear-secret`; at least 16 characters. Generate with `openssl rand -hex 32` and set the same value as the Zabbix global macro `{$ALLCLEAR.SECRET}`.                                                                                                                                        |
| `PORT`                     | no          | `8080`                          | Listen port (1-65535)                                                                                                                                                                                                                                                                                                          |
| `HOST`                     | no          | `0.0.0.0`                       | Listen address                                                                                                                                                                                                                                                                                                                 |
| `ALLOWED_ZABBIX_SERVERS`   | no          | any                             | Comma-separated origins devices may register against, e.g. `https://zabbix.example.com,https://monitor.example.net:8443`. Strongly recommended for anything reachable from the internet.                                                                                                                                       |
| `ALLOW_HTTP_ZABBIX`        | no          | `false`                         | Accept `http://` Zabbix servers. Lab use only: session ids travel unencrypted.                                                                                                                                                                                                                                                 |
| `STORE_PATH`               | no          | `./data/devices.json`           | Device registrations (JSON, written atomically via a `.tmp` rename). In Docker: `/data/devices.json` on the `/data` volume.                                                                                                                                                                                                    |
| `RELAY_VISIBLE_ALERTS`     | no          | `false`                         | `false` sends silent, data-only pushes the app re-raises after applying the per-severity switches (Android only - iOS never delivers them). `true` sends an alert the OS draws by itself, with the switches applied by the relay first: delivered even when the app is force-quit. Set `true` for iOS. See 4.2.                |
| `LOG_LEVEL`                | no          | `info`                          | `fatal` `error` `warn` `info` `debug` `trace` `silent`                                                                                                                                                                                                                                                                         |
| `LOG_PRETTY`               | no          | on unless `NODE_ENV=production` | Human-readable logs; needs the `pino-pretty` devDependency, which the Docker image does not ship (it falls back to JSON and says so).                                                                                                                                                                                          |
| `NODE_ENV`                 | no          | `development`                   | Set `production` in deployments (JSON logs, no pretty transport)                                                                                                                                                                                                                                                               |
| `APNS_KEY_PATH`            | for iOS     | -                               | Path to the `.p8` APNs authentication key                                                                                                                                                                                                                                                                                      |
| `APNS_KEY_ID`              | for iOS     | -                               | The key's 10-character id                                                                                                                                                                                                                                                                                                      |
| `APNS_TEAM_ID`             | for iOS     | -                               | Your Apple Developer Team ID                                                                                                                                                                                                                                                                                                   |
| `APNS_BUNDLE_ID`           | for iOS     | -                               | Bundle identifier of the iOS app; used as the APNs `apns-topic`                                                                                                                                                                                                                                                                |
| `APNS_PRODUCTION`          | no          | `true`                          | `true` → `api.push.apple.com` (TestFlight, App Store, enterprise builds); `false` → the sandbox (Xcode debug builds). Must match how the app was built.                                                                                                                                                                        |
| `APNS_CRITICAL`            | no          | `false`                         | Send qualifying **Disaster problems** as Critical Alerts (rings through the mute switch). Needs the Critical Alerts entitlement in the app build, `RELAY_VISIBLE_ALERTS=true`, **and** `EAS_HOST_GROUPS`. Granted for the Allclear iOS app on 2026-11-20; set `true` once a build carrying the entitlement is out - section 5. |
| `EAS_HOST_GROUPS`          | no          | _(empty: nothing qualifies)_    | Comma-separated Zabbix host groups whose Disaster problems may be critical - the transmitter groups carrying EAS. Whole names, case-insensitive. Empty qualifies nothing, so every Disaster stays Time Sensitive.                                                                                                              |
| `UPTIME_KUMA_SECRET`       | no          | _(empty: route disabled)_       | Shared secret Uptime Kuma sends in `x-allclear-secret` on `POST /notify/uptime-kuma`. Unset leaves the route unregistered entirely. Deliberately **not** the same value as `ALLCLEAR_WEBHOOK_SECRET`: two senders, two secrets. Section 12.                                                                                    |
| `UPTIME_KUMA_EAS_MONITORS` | no          | _(empty: nothing qualifies)_    | Comma-separated Uptime Kuma **monitor names** whose down-beats may ring a muted phone. Whole names, case-insensitive. Empty qualifies nothing, so no Uptime Kuma alert reaches a device at all.                                                                                                                                |
| `UPTIME_KUMA_MONITORS`     | no          | _(empty: nothing qualifies)_    | Comma-separated Uptime Kuma **monitor names** delivered through Allclear **without** `easCritical`: Time Sensitive, so they pierce a Focus mode but never the mute switch. The tier for monitors that must reach a phone promptly and have no claim on the EAS entitlement.                                                    |
| `UPTIME_KUMA_RECIPIENTS`   | no          | _(empty: nobody is notified)_   | Comma-separated Zabbix usernames an Uptime Kuma alert is delivered to. Uptime Kuma carries no recipient of its own, so the relay has to be told.                                                                                                                                                                               |
| `FCM_SERVICE_ACCOUNT_PATH` | for Android | -                               | Path to the Firebase service account JSON                                                                                                                                                                                                                                                                                      |

Setting none of the four `APNS_*` values disables iOS push with a start-up warning; setting some
but not all also disables it and names the missing ones. `FCM_SERVICE_ACCOUNT_PATH` unset disables
Android push. A key file that exists but cannot be read or parsed disables that platform as well
and the reason appears in the first log lines - check `GET /healthz` after every deploy.

### 4.1 What the payload looks like

**Silent (default, `RELAY_VISIBLE_ALERTS=false`).** Nothing the OS can draw.

| APNs                                                               | FCM                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------- |
| `apns-push-type: background`, priority `5` (APNs requires it)      | data-only message: no top-level `notification`                 |
| `aps.content-available: 1`; no `alert`, no `sound`, no `badge`     | no `android.notification` block, so the relay names no channel |
| `aps.thread-id` and `apns-collapse-id` = event id                  | `android.priority: high`, `android.ttl: 3600000`               |
| custom data: `eventid` `hostname` `severity` `status` `boardHint`? | the same `data` dictionary                                     |
| plus `subject` and `message` - the alert text for the app to use   | plus `subject` and `message`                                   |

The app reads every one of those keys (see `parsePush` in `apps/mobile/src/platform/push.ts`;
`apps/mobile/test/platform/push.test.ts` drives this module's own `notificationData()` into it, so
a renamed key fails a test rather than shipping). `status: RESOLVED` titles the notification
"Resolved"; `boardHint` names the board on a phone that
has not polled that host yet. The app
decides with the user's per-severity switches whether to show anything, and if so
raises a local notification on the channel `channelFor(severity)` picks - `allclear-disaster`,
`allclear-high` or `allclear-default`, the same three ids `severity.ts` knows. **In this mode the
relay does not select an Android channel; the app does.** Its notification id is derived from the
event id, so an update or a recovery replaces the earlier card the way the FCM `tag` used to.

**Visible (`RELAY_VISIBLE_ALERTS=true`).** The pre-1.0 behaviour, unchanged.

| APNs                                                                         | FCM                                                                                |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `apns-push-type: alert`, priority `10`, `aps.alert` = subject / message      | top-level `notification` = subject / message                                       |
| `aps.sound: default`, `aps.interruption-level` from severity (see section 5) | `android.notification.channelId` from severity, `tag` = event id, `sound: default` |
| `aps.thread-id` and `apns-collapse-id` = event id                            | `android.priority: high`, `android.ttl: 3600000`                                   |
| custom data without `subject` / `message` (the text is already in the alert) | the same `data` dictionary                                                         |

The text is left out of `data` here on purpose: a Zabbix `{ALERT.MESSAGE}` may be 4096 characters
and repeating it would push the APNs payload past its 4 KB limit.

### 4.2 Silent pushes and the delivery trade-off

Silent pushes are the only way the app's own per-severity switches can suppress a
notification on the device: a payload that carries alert text is drawn by the OS **before any app code runs** and
cannot be withdrawn. The cost is that delivery now depends on the app being woken, and the
platforms make no promise about that.

- **iOS throttles background pushes.** They are budgeted, and the system may hold or coalesce them
  when the device is in Low Power Mode, on a poor connection, or when the user rarely opens the
  app. A Disaster can therefore arrive minutes late rather than at once.
- **A force-quit iOS app does not run background handlers at all.** If the user has swiped Allclear
  out of the app switcher, a background push wakes nothing and no notification appears until the
  app is opened again. (Android is more forgiving: a high-priority data message wakes an app that
  was merely backgrounded, but a **force-stopped** app - _Settings → Apps → Force stop_ - is also
  never woken.)
- **Critical Alerts need a visible alert** (section 5). The full-volume _sound_ lives in the aps alert
  payload and only the relay builds it, so `APNS_CRITICAL=true` only has an effect when
  `RELAY_VISIBLE_ALERTS=true` as well. The interruption level itself is not the obstacle: it is a
  property of the notification content, and a locally raised notification can be `.critical` too.

Choose per deployment:

| You want                                                            | Set                                    |
| ------------------------------------------------------------------- | -------------------------------------- |
| The device itself to apply the per-severity switches (Android only) | `RELAY_VISIBLE_ALERTS=false` (default) |
| Every page delivered, force-quit app and Low Power Mode included    | `RELAY_VISIBLE_ALERTS=true`            |

With `true`, the relay applies each device's per-severity switches before it sends, and the
lock-screen notification is otherwise in the OS's hands - an iOS Focus mode or the per-severity
Android channel silences it. There is no in-app quiet-hours window; Focus is that window. The relay logs
`alerts: "visible" | "silent"` at start-up and warns when visible alerts are on, so which mode a
box is running in is never a guess.

## 5. APNs setup (iOS)

1. **Create an APNs key.** [developer.apple.com](https://developer.apple.com/account) →
   _Certificates, Identifiers & Profiles → Keys → +_. Name it, tick **Apple Push Notifications
   service (APNs)**, _Continue_, _Register_, **Download**. The `.p8` file can be downloaded exactly
   once; store it with your other secrets. Note the **Key ID** shown next to the key.
2. **Team ID.** _Membership details_ in the developer account (10 characters).
3. **Bundle ID.** The identifier of the iOS app (_Identifiers → App IDs_), which must have the
   **Push Notifications** capability enabled. It is the APNs topic; a token from an app with a
   different bundle id is rejected with `DeviceTokenNotForTopic`.
4. **Environment.** One key works for both APNs environments, but a device token is valid in only
   one of them. Set `APNS_PRODUCTION=true` for TestFlight, App Store and enterprise/MDM builds,
   `false` for Xcode debug builds. A mismatch shows up as `BadDeviceToken`, and the relay deletes
   that registration; the app re-registers on its next launch once the setting is right.
5. **Relay settings.**

   ```sh
   APNS_KEY_PATH=/keys/AuthKey_ABC123DEFG.p8
   APNS_KEY_ID=ABC123DEFG
   APNS_TEAM_ID=TEAM123456
   APNS_BUNDLE_ID=org.example.allclear
   APNS_PRODUCTION=true
   ```

   In Docker mount the key read-only (`-v /srv/allclear/keys:/keys:ro`). The `keys/` folder and
   `*.p8` are git-ignored.

**Background Modes.** The default silent payload only works when the iOS app is built with
_Background Modes → Remote notifications_ (`docs/DEPLOY.md` section 2.3 lists the capabilities).
Without it iOS delivers the background push to nothing and no notification is ever raised.

**Time Sensitive notifications.** With `RELAY_VISIBLE_ALERTS=true` the relay sends a **new Disaster
problem** with `interruption-level: time-sensitive`, which breaks through Focus modes and
notification summaries when the app carries the **Time Sensitive Notifications** capability (Xcode →
_Signing & Capabilities → + Capability_; no Apple approval needed). The Allclear iOS build carries
it from 1.0.10.

That one case is the whole list. High, every lower severity, and every recovery or update are
`active` and respect Focus - deliberate, and why the app has no quiet-hours setting of its own.
Until 1.0.10 High was Time Sensitive as well, and so were Disaster recoveries; piercing a Focus is
the strongest thing this relay can do to someone's evening, so it is now reserved for "a service is
down right now". Change the rule in `interruptionLevel()` (`src/severity.ts`) - a relay redeploy, no
app change. In the silent mode the interruption level is not part of the payload at all: the app
raises the notification and the OS treats it as an ordinary local notification.

Time Sensitive does **not** override the ring/silent switch or the volume. Only Critical Alerts do.

**Critical Alerts (Disaster).** Critical alerts play a sound at full volume even when the phone is
muted or in Do Not Disturb. They need `RELAY_VISIBLE_ALERTS=true` (the level lives in the alert
payload the relay sends) plus an entitlement Apple grants per app, and Apple grants it only to apps
that can **enforce** a medical, home-security or public-safety use.

A general-purpose monitoring client usually cannot: nothing stops an administrator labelling a
disk-space warning "Disaster". Allclear was refused on that reasoning on 2026-09-08 and again on
2026-09-13. It was **granted on 2026-11-20**, at the third request, once the ask was scoped to the
EAS transmitter groups - the hosts carrying Emergency Alert System traffic, which is a public-safety
obligation rather than a general monitoring convenience. The build has carried
`com.apple.developer.usernotifications.critical-alerts` since 1.0.16.

Enabling it on a deployment takes **four** things, and the feature fails closed and silent if any
one of them is missing:

1. **Critical Alerts** enabled on the App ID, and
   `com.apple.developer.usernotifications.critical-alerts` in the app's entitlements.
2. The app must request `.criticalAlert` when it asks for notification authorization. This is
   **not** done through the Capacitor push plugin - `requestPermissions()` has no option for it.
   Allclear does it natively in `ios/App/App/AppDelegate.swift`. Without `.criticalAlert` in the
   request, iOS never records a critical-alert setting for the app, the user is never shown the
   switch, and the entitlement on its own does nothing at all.
3. `APNS_CRITICAL=true` **and** `RELAY_VISIBLE_ALERTS=true` here. The critical sound only exists on
   a visible alert.
4. `EAS_HOST_GROUPS` listing the transmitter groups. `isEasCritical()` fails closed: with the list
   empty nothing qualifies, every Disaster sends as Time Sensitive instead, and no error is raised.

Where it is not available, the ways to ring a muted phone are outside the app: add Allclear to the
_Allowed Apps_ of the on-call Focus, use an Apple Watch (it taps the wrist regardless of the mute
switch), or add a Zabbix escalation step that calls or texts through a telephony provider from a
contact with **Emergency Bypass** enabled.

## 6. FCM setup (Android)

1. Create or open the Firebase project that the Android app is registered in (the app's
   `google-services.json` comes from the same project; see `docs/DEPLOY.md`).
2. _Project settings → Cloud Messaging_: make sure the **Firebase Cloud Messaging API (V1)** is
   enabled (it links to the Google Cloud console if not).
3. _Project settings → Service accounts → Generate new private key_. Download the JSON, store it
   with your secrets, and point `FCM_SERVICE_ACCOUNT_PATH` at it
   (`/keys/firebase-service-account.json` in the compose example). `*service-account*.json` is
   git-ignored.
4. Nothing else is needed on the relay. Messages go out at Android priority `high` with a one-hour
   TTL. By default they are **data-only**, so the relay names no notification channel: the app
   picks one of the three channels it creates on first launch - `allclear-disaster`,
   `allclear-high`, `allclear-default` - when it raises the notification, and users still tune
   sound and vibration per channel in Android settings. It also derives the notification id from
   the event id, so an update or a recovery replaces the original card. With
   `RELAY_VISIBLE_ALERTS=true` the relay chooses the channel from the severity itself and sets
   `tag` to the event id instead.

## 7. Running

### Docker

The build context is this folder, so the same command works from the repository root, from CI, or
from a checkout that contains only `services/push-relay`:

```sh
docker build -t allclear-push-relay services/push-relay

docker run -d --name allclear-push-relay --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  --env-file /srv/allclear/relay.env \
  -e STORE_PATH=/data/devices.json \
  -e APNS_KEY_PATH=/keys/AuthKey.p8 \
  -e FCM_SERVICE_ACCOUNT_PATH=/keys/firebase-service-account.json \
  -v /srv/allclear/keys:/keys:ro \
  -v allclear-relay-data:/data \
  allclear-push-relay
```

The image runs as the unprivileged `node` user, exposes 8080, keeps registrations on the `/data`
volume (mount it, or every phone has to sign in again after an upgrade) and defines a
`HEALTHCHECK` against `/healthz`.

### Docker Compose

```sh
cd services/push-relay
cp docker-compose.example.yml docker-compose.yml
cp .env.example .env            # fill in ALLCLEAR_WEBHOOK_SECRET and the APNS_* / FCM_* values
mkdir -p keys                   # AuthKey.p8 and firebase-service-account.json go here
docker compose up -d --build
docker compose logs -f push-relay
```

`docker-compose.example.yml` binds the relay to `127.0.0.1:8080` and contains a commented Caddy
service that terminates TLS with an automatic certificate; uncomment it if you have no proxy
already.

### Without Docker

Node 20 or newer. From the repository root:

```sh
pnpm install
pnpm build                      # compiles to services/push-relay/dist
set -a; . services/push-relay/.env; set +a
node services/push-relay/dist/server.js
```

For development, `pnpm dev:relay` (or `pnpm --filter @allclear/push-relay dev`) runs `tsx watch`
with pretty logs.

## 8. Reverse proxy and TLS

The relay speaks plain HTTP and is meant to sit behind a TLS terminator on the same host. Both the
Zabbix server (outbound webhooks) and the phones (registration) must reach it over **HTTPS** with
a certificate they trust; the Zabbix webhook has no "ignore certificate" switch.

nginx:

```nginx
server {
    listen 443 ssl http2;
    server_name push.example.com;
    ssl_certificate     /etc/letsencrypt/live/push.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/push.example.com/privkey.pem;

    location / {
        proxy_pass         http://127.0.0.1:8080;
        proxy_set_header   Host $host;
        proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto https;
        client_max_body_size 64k;    # the relay rejects larger bodies anyway
    }
}
```

Caddy (one line, automatic Let's Encrypt):

```
push.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Optional hardening at the proxy: allow `POST /notify` only from your Zabbix server's addresses,
and expose `/devices` only to the networks your phones use (or everywhere - registration is
already gated by a live Zabbix session). Then build the app with
`VITE_PUSH_RELAY_URL=https://push.example.com` and set the Zabbix macro
`{$ALLCLEAR.RELAY_URL}` to the same value.

## 9. Health check

```sh
curl -s https://push.example.com/healthz
# {"ok":true,"apns":true,"fcm":true}
```

- `ok` is `true` whenever the process is serving; `apns` / `fcm` tell you which senders
  initialised at start-up. A platform that is `false` when you expected `true` means a missing or
  unreadable key; the reason is in the first log lines after start.
- `build.startedAt` later than your deploy means the process restarted on the new image.
  `build.sha` pins down exactly which commit, when the image was built with one (section 3).
- The Dockerfile's `HEALTHCHECK` polls the same path every 30 s; `docker ps` shows `healthy`.
- Monitor the relay from Zabbix itself: an HTTP agent item on `https://push.example.com/healthz`
  with a JSONPath preprocessing step `$.ok` (and `$.apns`, `$.fcm`), and a trigger when any of
  them is not `true`. If the relay is down, Zabbix's own webhook failures also appear in
  _Reports → Action log_.

## 10. Troubleshooting

| Symptom                                                                               | Cause and fix                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exits at start with `Invalid configuration:` and a list                               | Fix every listed variable at once (`ALLCLEAR_WEBHOOK_SECRET` missing or shorter than 16 characters is the usual one). `.env.example` documents each.                                                                                                                                                                                                                               |
| Log says `APNs disabled: ENOENT ...` or `FCM disabled: ...`                           | Wrong path or the key is not mounted into the container. Check the `-v .../keys:/keys:ro` mount and that `APNS_KEY_PATH` / `FCM_SERVICE_ACCOUNT_PATH` are the paths **inside** the container.                                                                                                                                                                                      |
| `/notify` answers `401 unauthorized`                                                  | The Zabbix macro `{$ALLCLEAR.SECRET}` and `ALLCLEAR_WEBHOOK_SECRET` differ. Re-paste both; the relay trims surrounding whitespace, Zabbix does not. Restart the relay after editing `.env`.                                                                                                                                                                                        |
| `/notify` answers `429 rate_limited`                                                  | More than 60 webhooks per minute with the right secret, or more than 20 attempts a minute from this address with a wrong one. Usually a flapping trigger or an action that notifies a very large group; Zabbix retries automatically after its _Attempt interval_.                                                                                                                 |
| `/devices` answers `429 rate_limited`                                                 | More than 10 registrations a minute from one address - normally many phones behind one NAT re-registering at once. They retry at the next sign-in; raise the limit only after ruling out a sign-in loop.                                                                                                                                                                           |
| `/notify` answers `400 invalid_severity` / `invalid_status`                           | Someone used the Zabbix **Test** dialog without replacing `{EVENT.NSEVERITY}` / `{EVENT.VALUE}`, or a hand-written integration sends unexpected values. Accepted values are in section 3.                                                                                                                                                                                          |
| `/notify` answers `200 {"sent":0,"failed":0}` and no push arrives                     | No device is registered for that `recipient` on that `server`. The user must have signed in to the app since the relay went live; _Send to_ must be the username, not an email; `{$ZABBIX.URL}` must have the same origin as the server URL entered in the app. Or the same `eventid`+`status`+`recipient` was sent inside the last 60 s (the log says `duplicate inside window`). |
| `"failed":1` with `notify: send failed ... BadDeviceToken` / `DeviceTokenNotForTopic` | The token belongs to the other APNs environment (`APNS_PRODUCTION` mismatch) or to a different bundle id. The relay removed that registration; fix the setting and relaunch the app so it re-registers.                                                                                                                                                                            |
| `"failed":1` with `notify: send failed ... PayloadTooLarge`                           | A `{ALERT.MESSAGE}` close to the 4096-character maximum leaves no room inside the 4 KB APNs payload. Shorten the media type's message template - the app shows the full problem once it is opened, so the notification only needs the headline.                                                                                                                                    |
| `"failed":1` with `notify: platform not configured on this relay`                     | A device of a platform whose sender is disabled (see `/healthz`). Configure the APNs or FCM variables.                                                                                                                                                                                                                                                                             |
| App shows `403 server_not_allowed` while registering                                  | The Zabbix origin is not in `ALLOWED_ZABBIX_SERVERS` (compare scheme, host **and** port), or it is `http://` and `ALLOW_HTTP_ZABBIX` is `false`.                                                                                                                                                                                                                                   |
| App shows `403 invalid_session`                                                       | Zabbix rejected the session (expired, auto-logout, server upgrade). Signing in again re-registers.                                                                                                                                                                                                                                                                                 |
| App shows `502 zabbix_unreachable`                                                    | The relay cannot reach the user's Zabbix: DNS, firewall, or a private CA the relay does not trust. Mount the CA and set `NODE_EXTRA_CA_CERTS=/keys/ca.pem`, or use a public certificate on Zabbix.                                                                                                                                                                                 |
| Pushes arrive but do not break through Focus                                          | Only a **new Disaster problem** is Time Sensitive; High, lower severities, recoveries and updates respect Focus by design. Check the build carries the Time Sensitive capability (1.0.10 and later do) and that `RELAY_VISIBLE_ALERTS=true`. Only a new Disaster on a group in `EAS_HOST_GROUPS` overrides the mute switch, and only with `APNS_CRITICAL=true` - see section 5.    |
| Nothing appears on iOS until the app is opened                                        | A force-quit iOS app runs no background handler, and iOS never delivers the silent form to the app at all - section 4.2. `RELAY_VISIBLE_ALERTS=true` is required on iOS.                                                                                                                                                                                                           |
| Nothing appears on Android and the log says `"sent":1`                                | The app was **force-stopped** (_Settings → Apps → Allclear → Force stop_), so Android delivers no data message to it. Opening the app once is enough. Also check the notification permission (Android 13+) is granted.                                                                                                                                                             |
| A notification arrives while the phone is in a Focus mode                             | Expected for a new Disaster problem: that one case is Time Sensitive. Anything else means the Focus is allowing Allclear through - check its settings. A severity whose switch is off never notifies at all.                                                                                                                                                                       |
| `Device store ... is not readable` at start                                           | `devices.json` is corrupt or has a foreign shape. Move it aside (registrations are lost; phones re-register on next launch) or restore it from a backup of the volume.                                                                                                                                                                                                             |
| `LOG_PRETTY requested but pino-pretty is not installed`                               | Expected in the Docker image; set `LOG_PRETTY=false` or ignore. Logs are JSON.                                                                                                                                                                                                                                                                                                     |
| Duplicate pushes on one phone                                                         | The phone is registered twice with different tokens (rare: a reinstall that produced a new token before the old one was reported dead). The stale token disappears on the first `Unregistered` answer from the provider.                                                                                                                                                           |

Set `LOG_LEVEL=debug` while diagnosing; every `/notify` logs `dispatched` with `sent`/`failed`
counts and every failed send logs the provider's reason. Nothing at any level logs the secret,
session ids or raw device tokens.

## 11. Development

## 12. The Uptime Kuma backstop

```
src/
  server.ts       entry point: config → senders → store → Fastify, graceful shutdown
  app.ts          routes, JSON schemas, x-allclear-secret check, rate limit hook
  config.ts       environment parsing; every problem reported at once
  zabbix.ts       user.checkAuthentication verifier and URL normalisation
  store.ts        JSON device store keyed by sha256(token), atomic writes
  notify.ts       fan-out per recipient, de-duplication, dead-token cleanup
  dedupe.ts       60-second seen-recently window
  rateLimit.ts    token buckets (60/min per secret, 20/min per address on /notify, 10/min on /devices)
  severity.ts     Zabbix severity/status parsing, APNs interruption level, Android channel
                  (both only used when RELAY_VISIBLE_ALERTS=true)
  senders/        apns.ts (apns2, HTTP/2 + JWT), fcm.ts (firebase-admin), types.ts
test/             vitest: routes via app.inject(), fake verifier and senders, store, config
```

From the repository root:

```sh
pnpm --filter @allclear/push-relay typecheck
./node_modules/.bin/eslint services/push-relay
./node_modules/.bin/vitest run --project push-relay
```

The relay has no dependency on the app or the client package; it builds and ships from this folder
alone.

## 12. The Uptime Kuma backstop

Every alert above starts at Zabbix, and the relay's own health is watched _from_ Zabbix - so the one
failure this chain cannot report is Zabbix being down. `POST /notify/uptime-kuma` exists for that
case and nothing else.

It is not a second general-purpose alert source. A monitor reaches a device only by being named in
one of two allowlists, and anything on neither is accepted with 200 and dropped:

| List                       | Sends                              | Reaches                                            |
| -------------------------- | ---------------------------------- | -------------------------------------------------- |
| `UPTIME_KUMA_EAS_MONITORS` | Disaster **with** `easCritical`    | Rings through a Focus mode **and the mute switch** |
| `UPTIME_KUMA_MONITORS`     | Disaster **without** `easCritical` | Pierces a Focus mode, never the mute switch        |

A name on both lands in the EAS tier - the second list widens what is _delivered_, never what is
_critical_ - and the relay warns at start-up so you can say which you meant. There are two
independent gates and both fail closed:

1. **Uptime Kuma decides what to send.** Assign its webhook notification only to the monitors that
   matter, so nothing else is even transmitted.
2. **The relay decides what qualifies.** `classifyMonitor()` matches whole names against the two
   lists, case-insensitively, never as a substring - so
   `Transmitter A - decommissioned` cannot inherit Critical from `Transmitter A`.

The second gate is the one that matters. Section 5 records why Apple refused the entitlement twice:
the gate has to be one the app cannot widen. A monitor name in a webhook body is an assertion by
whoever holds the secret, so it can never be the thing that grants Critical - the relay's own list
is.

### What belongs on the EAS allowlist

`UPTIME_KUMA_EAS_MONITORS` is not a list of important things. Everything on it sends at Disaster
with `easCritical`, which means it may ring through a silenced phone on an entitlement Apple refused
twice before granting. The test for an entry is not "does this matter?" - plenty of things matter -
but **"is this a link in the chain by which EAS reaches air?"**

That test admits more than transmitters. The live example: `VPN | Global Protect (Palo Alto)` is on
the list, and a firewall looks like scope creep until you know that the Palo Alto carries the path
by which Asterisk receives EAS calls. When it froze, EAS calls could not arrive. That is an EAS
outage wearing a networking costume, and it qualifies.

Which is the reason for this subsection. The entitlement is defensible only while every entry can be
explained, and a monitor's name rarely explains itself - nothing in
`VPN | Global Protect (Palo Alto)` says "EAS". **When you add an entry, record the dependency here**,
in one line, so the reasoning outlives whoever knew it:

| Monitor | Why it is in the EAS chain  |
| ------- | --------------------------- |
| `VPN    | Global Protect (Palo Alto)` | Carries the path by which Asterisk receives EAS calls; froze completely on 2026-12-28 and EAS calls could not be received. |

An entry you cannot write that line for belongs in `UPTIME_KUMA_MONITORS`, which reaches a phone
just as promptly but cannot override a mute switch, or in Uptime Kuma's own notification channels.
Use one of those rather than widening this list.

### Setting it up in Uptime Kuma

1. Add a notification of type **Webhook**, POST to `https://<relay>/notify/uptime-kuma`.
2. Add a custom header `x-allclear-secret: <UPTIME_KUMA_SECRET>`.
3. Assign that notification **only** to the EAS transmitter monitors. Do not tick "Apply to all
   existing monitors".
4. Set `UPTIME_KUMA_EAS_MONITORS` to those monitor names, exactly as Uptime Kuma spells them, and
   `UPTIME_KUMA_RECIPIENTS` to the Zabbix usernames who should be woken.

The built-in webhook body (`monitor.name` + `heartbeat.status`) works as-is. If you prefer not to
depend on Uptime Kuma's shape across upgrades, use its custom-body option and send
`{"monitorName": "...", "status": 0, "msg": "..."}` instead - both are accepted.

A monitor on the EAS list going **down** sends at Disaster with `easCritical`, which is what reaches
Critical when `APNS_CRITICAL=true`; one on `UPTIME_KUMA_MONITORS` sends the same Disaster without it
and stops at Time Sensitive. Its recovery sends at Disaster too, and resolves to `active` - good news stays
quiet. Pending and maintenance beats are ignored. Repeated down-beats for one monitor dedupe inside
the usual minute, so a retrying Uptime Kuma rings a phone once rather than once per beat.

Confirm it is armed after deploying with `GET /healthz`, which reports
`uptimeKuma: { enabled, easMonitors, standardMonitors, recipients }` - counts only, never the
monitor names. The start-up log _does_ print the names, because a typo fails closed and silently and
logs are operator-only; `/healthz` is polled, which is why that one does not.
