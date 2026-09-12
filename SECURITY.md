# Security policy

Allclear is an on-call tool that holds a live session to a monitoring server, so we take reports
seriously and try to make it easy to tell us.

## Reporting a vulnerability

Please do **not** open a public issue for anything security-related.

Use GitHub's private vulnerability reporting on this repository (_Security_ tab → _Report a
vulnerability_). Include the version or commit, the platform (web / iOS / Android / relay), the
Zabbix version if relevant, and steps to reproduce. Invented host names and data are fine and
preferred; never paste a real server URL, session id, device token or webhook secret into a report.

What to expect:

- an acknowledgement within **5 working days**;
- a fix or mitigation for confirmed issues within **30 days** where we can, with a security advisory
  and a patch release; longer if it needs coordination with Zabbix or a platform vendor;
- credit in the advisory if you would like it.

Findings in Zabbix itself belong with the Zabbix security team, not here.

## Supported versions

Only the latest minor release (and `main`) receives security fixes. Allclear supports Zabbix
6.0 LTS and newer; we do not patch issues that only affect Zabbix versions the app does not support.

## What the app stores and where

The app has **no backend of its own** except the optional push relay.

| Data                                                | Where                                                                                                                                   |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Zabbix **password**                                 | **Nowhere.** It is sent once to `user.login` and discarded.                                                                             |
| Zabbix **session id**                               | Native apps: the OS keychain / keystore (Capacitor Secure Storage), behind biometric unlock. Web build: browser storage for the origin. |
| Server URL and username                             | App preferences on the device, so the sign-in screen can prefill them.                                                                  |
| Boards, device-kind rules, notification preferences | App preferences on the device; exportable as JSON by the user.                                                                          |
| Problems, hosts, items, users                       | In memory only, refreshed by polling; nothing is cached to disk.                                                                        |
| Push device token                                   | On the device and, when a relay is configured, on **your** relay.                                                                       |

Everything the user can see or change goes through the Zabbix API with **their own account**, so
Zabbix permissions are the security boundary. The app cannot escalate them.

### The push relay (`services/push-relay`)

- Stores: device tokens, the Zabbix server origin and username each token belongs to, a **hash**
  of the session id used to verify the registration, and each device's notification preferences -
  its per-severity switches. It never stores passwords or problem contents. Nothing time-based is
  kept: silencing by time of day is the phone's Focus mode, which the relay never sees.
- The preferences are held so the relay can apply them **before** it sends, which is what makes
  the app's Settings screen truthful on iOS: silent push is unavailable there
  (`@capacitor/push-notifications` does not support it), so the device cannot filter for itself.
  The trade-off is that a user's severity choices leave the phone and sit on the relay,
  associated with their Zabbix username. Devices registered before this existed send no
  preferences and are not filtered.
- Verifies each registration against the user's own Zabbix server (`user.checkAuthentication`),
  so it has no accounts of its own. `ALLOWED_ZABBIX_SERVERS` restricts which servers it accepts.
- Lets a device request a test push **to itself** (`POST /devices/:token/test`), authenticated by
  the device token alone - the same trust as unregistering. The app never holds the webhook
  secret, so this is the only push it can cause, and only to the phone that asked. Rate-limited
  per token and per address; the test goes through the device's own severity switches.
- **Passes** the alert subject and message through to Apple or Google so the phone can show them.
  By default the push is silent and that text rides in the payload's `data` for the app to render;
  with `RELAY_VISIBLE_ALERTS=true` it rides in the alert the OS draws. Either way it reaches the
  push provider, so keep host names and trigger text free of anything that must not leave your
  network - the same rule that already applies to any email or SMS media type in Zabbix.
- Accepts webhooks only with the shared `x-allclear-secret` (constant-time comparison), rate-limits
  `/notify`, caps request bodies at 64 KB and redacts the secret and `Authorization` headers from
  logs. Device tokens appear in logs only as hashes.
- Should always sit behind TLS. Deployment hardening is in
  [`docs/DEPLOY.md`](docs/DEPLOY.md#5-security-notes).

## Scope

In scope: the mobile app (web, iOS, Android), `packages/zabbix-client`, the push relay, the Zabbix
media type and example action in `zabbix/`, and the documentation where it gives insecure advice.

Out of scope: vulnerabilities in Zabbix, Capacitor plugins or other dependencies (report those
upstream, but do tell us so we can bump the version), and issues that require a compromised device
or a compromised Zabbix administrator account.

## For deployers

- Keep the app and the relay updated; watch the repository's security advisories.
- Never commit secrets. `.gitignore` excludes `*.p8`, `*.p12`, `*service-account*.json`,
  `services/push-relay/keys/`, `.env*` and `*.private.json`.
- Prefer the native apps for on-call use; the web build keeps its session in browser storage and
  depends on your reverse proxy configuration.
