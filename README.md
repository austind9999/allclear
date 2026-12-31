# Allclear

**Is everything OK right now?**

Allclear is an open-source Zabbix client for phones. It answers that one question in the first
hundred pixels of the screen, then lets on-call staff work problems (acknowledge, message, suppress,
change severity, close), browse hosts and put hosts into maintenance - from the phone in their
pocket.

[![Download on the App Store](https://img.shields.io/badge/App%20Store-Allclear%20Monitoring-0d96f6.svg?logo=apple)](https://apps.apple.com/app/allclear-monitoring/id6809243952)
[![CI](https://github.com/austind9999/allclear/actions/workflows/ci.yml/badge.svg)](https://github.com/austind9999/allclear/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-9184d9.svg)](LICENSE)
[![Zabbix 6.0+](https://img.shields.io/badge/Zabbix-6.0%20LTS%20and%20newer-232532.svg)](docs/ZABBIX.md)

**On the App Store:** [Allclear Monitoring](https://apps.apple.com/app/allclear-monitoring/id6809243952)
for iPhone. You need a Zabbix server to use it for real - or open it with no server at all and the
demo account below to see every screen against invented data.

## What it is

- **Your Zabbix, your account.** You sign in with your own Zabbix credentials (`user.login` -
  internal or LDAP, whatever the server uses). Zabbix permissions apply as-is: what you can see and
  do in the app is exactly what you can see and do in the Zabbix frontend, and both always agree
  because every read and write goes through the Zabbix API.
- **No backend of its own.** The app talks to your Zabbix server directly. The only optional
  service is a small, self-hosted [push relay](#push-notifications), because Zabbix cannot talk to
  Apple's or Google's push services on its own.
- **Boards instead of host lists.** Hosts roll up into user-defined boards (one per transmitter
  site, one per studio, one for the core network...), so an engineer sees "KXYZ off air" rather than
  a list of 300 hosts.
- **One codebase, three targets.** React + TypeScript + Vite as a PWA, wrapped with Capacitor for
  iOS and Android (native push, keychain storage, biometric unlock).
- **Invented sample data only.** Nothing in this repository describes a real deployment. The demo
  mode and the tests use made-up stations (KXYZ, KQRS), hosts (`kxyz-tx-01`, `core-sw-01`,
  `ups-studio-a`) and people (Ada Dawson, Ben Ortiz, Chidi Okoro, Dana Ruiz, Eli Novak).

## Screenshots

Captured from demo mode on an iPhone simulator, so everything shown is invented - see
[`docs/screenshots/`](docs/screenshots/README.md) for the capture recipe and the
no-organisation-data rule.

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/screenshots/status.png" alt="Status" width="300"></td>
    <td align="center" width="50%"><img src="docs/screenshots/problems.png" alt="Problems" width="300"></td>
  </tr>
  <tr>
    <td align="center"><b>Status</b><br>headline, severity counts, On air tiles</td>
    <td align="center"><b>Problems</b><br>Active, grouped by severity, with quick-ack</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/hosts.png" alt="Hosts" width="300"></td>
    <td align="center"><img src="docs/screenshots/settings.png" alt="Settings" width="300"></td>
  </tr>
  <tr>
    <td align="center"><b>Hosts</b><br>boards as sections, grouped by device kind</td>
    <td align="center"><b>Settings</b><br>per-severity push switches</td>
  </tr>
</table>

Two more are still to come: `host-detail.png` (stat cards and the 24 h sparkline) and
`problem-detail.png` (action grid, fact cards and the history rail).

The fastest look at the app is still the real thing: install it from the
[App Store](https://apps.apple.com/app/allclear-monitoring/id6809243952) and sign in with the demo
account, or run `pnpm dev` and tap **Try it with sample data**.

## Features by screen

### Status (home tab)

- A **headline** coloured by state: "All systems healthy", "2 systems degraded", "1 system down" -
  or, when an on-air board has a Disaster problem, the board names themselves: "KXYZ & KQRS off
  air". The sub-line gives the rest: more problems, suppressed count, healthy hosts of total.
- **Severity counts** for Disaster, High, Average, Warning and Information.
- **On air**: one tile per on-air board with its worst status word (OK, Warning, Degraded, Down).
  Unhealthy tiles widen, glow in the severity colour and list their problem hosts.
- **Active problems**: the top three, each with a one-tap **quick-ack**. The toast offers Undo.
- **Infrastructure**: the remaining boards as a list with a status dot per board.
- **Search** across host names, templates and host groups; instant, case-insensitive, 40 rows max.
- A **Live** indicator that reflects the last successful poll ("Offline · last 09:38" otherwise),
  and pull-to-refresh.

### Problems

- **Active**, grouped by severity from Disaster down to Information, with quick-ack on every row.
- **Acked**: everything that no longer needs a decision - acknowledged (by whom), suppressed (for how
  long), in maintenance, or assigned ("→ Dana").
- **Timeline**: today's events on a time rail - problem starts, acknowledgements, suppressions,
  manual closes and resolutions - built from `event.get`.
- Honest empty states: "No active problems. Last one resolved 07:55."

### Hosts and boards

- Boards as sections, each with its hosts grouped by **device kind** (transmitters, switches, UPS...).
- Board detail: summary ("3 of 14 need attention"), the board's rules, problem hosts first.
- The same search as on Status; results show `board · template`.

### Host detail

- Status and age ("Down · 12m"), interface and address, maintenance tag, host-group tags.
- Three stat cards: **Uptime 30d** (from `trend.get`), **Last seen**, **Problems**.
- **Latest data** - the three most relevant items for the host's kind - and a 24-hour sparkline.
- Problems on this host, siblings on the same board.
- **Maintenance**: put the host into maintenance for 1 hour, 4 hours, until 08:00 tomorrow or until
  removed (a real Zabbix maintenance period, data collection on), and end it again.
- **Open in Zabbix** deep link.

### Problem detail

- Severity, status line ("Unacknowledged", "Acknowledged by Ada D.", "Suppressed · 1 hour",
  "Suppressed by maintenance"), title, host and board, trigger description.
- Five actions: **Acknowledge**, **Suppress** (30 min, 1 h, 4 h, until 08:00 tomorrow,
  indefinitely), **Assign** (any Zabbix user; stored as an acknowledgement message), **Message**
  (a thread of acknowledgement messages) and **Severity** (changes this event only).
- Fact cards - Started, Trigger, Affects, Assigned, Event, Operational data, Tags - and a history
  rail with every acknowledgement, message, suppression and severity change.
- **Open in Zabbix** and **Close problem** (only when the trigger allows manual close).
- Every write is optimistic: the toast says "Acknowledged · written to Zabbix"; on an API error the
  app reverts and offers a retry.

### Settings

- Account card and **Sign out**. The tags read role and Zabbix version: the handoff's "LDAP" and
  on-call tags are not shown because Zabbix exposes neither an authentication source nor an on-call
  schedule through its API, and an invented tag is worse than a missing one.
- **Push notifications**: a switch per severity and a **Send a test notification** button that
  sends a real push to this phone through the relay (an in-app preview on the web). There are no
  in-app quiet hours: silencing by time of day is the phone's Focus mode.
- **Boards**: the list, a full editor (name, "Show on the On-air board", host-group chips,
  device-kind chips, optional host-name pattern, a live "27 hosts match" line), **Add board**,
  **One board per host group** (undoable) and **Export / Import JSON**. Boards that currently match no host are hidden on the Hosts tab until **Show empty
  boards** is switched on in Settings.
- **Device kinds**: the classification rules with the hosts each one claims, **Reset to defaults**
  and **Export / Import JSON** - the broadcast vocabulary is a default, not a hard-code.
- **Source**: Zabbix version, host and group counts, session note ("your own Zabbix permissions
  apply · token in the device keychain"), poll interval.

### Sign-in, lock and access denied

- Server, username, password. The server URL and username are remembered; the password never is.
- Biometric unlock (Face ID, fingerprint) gates the app after the first sign-in; the session id lives
  in the OS keychain. The prompt is raised automatically when the app is opened from cold, so no tap
  is needed; cancelling it leaves the **Unlock** button as the retry.
- If the account authenticates but can see no hosts, an **Access denied** screen explains why (no
  user group with host access) and offers **Request access** and **Switch account**.

## The roll-up model

A **board** is `{ id, name, groups, kinds, pattern?, air }`:

- A host belongs to the **first** board whose `groups` intersect the host's Zabbix host groups **or**
  whose `kinds` include the host's kind.
- `pattern` is a **fallback only** - a case-insensitive regex on the host name that claims hosts no
  board matched by group or kind.
- Hosts that match nothing land in an automatic **Unassigned hosts** board.
- Board status is the worst severity among its hosts' problems, **excluding suppressed problems and
  hosts in maintenance**. The same rule drives the headline, the severity counts and every status
  dot. Information-level problems never make a host unhealthy.
- `air: true` boards render as tiles in **On air**; the rest form the **Infrastructure** list.

A host's **kind** (device class) is derived from its name and template names by an ordered list of
regex rules in [`config/kinds.json`](config/kinds.json); the first match wins, otherwise `Other`.
The shipped rules use broadcast vocabulary - transmitters, STL, UPS, routers, switches, storage,
servers - as a _default_, not a hard-code; they are user data and editable.

A fresh install starts with **one board per Zabbix host group**, none on air.

## Zabbix compatibility

Allclear supports **Zabbix 6.0 LTS and newer** (6.0, 6.4, 7.0, 7.2 and later). The client in
`packages/zabbix-client` detects the server version with `apiinfo.version` and shims the
differences: `auth` in the request body (6.0) versus `Authorization: Bearer` (7.x; 7.2 removed the
body field), `selectGroups` versus `selectHostGroups` on `host.get`, and the like. The full method
mapping, the minimum permissions and troubleshooting notes are in [`docs/ZABBIX.md`](docs/ZABBIX.md).

## Quick start

Prerequisites: **Node 20** and **pnpm 9** for the web app and the tests; the Capacitor CLI needs
**Node 22** for the native builds. The easiest way to get the right pnpm is corepack, which reads
the `packageManager` field in `package.json`:

```sh
corepack enable
pnpm install
pnpm dev
```

The 0.1 scaffold is built against **React 19** and **Capacitor 8** (the original brief named React 18
and Capacitor 6; the newer majors were chosen because the project starts now). This matters mainly
for the native projects - `cap add ios` / `cap add android` produce different templates per major, so
follow [`docs/DEPLOY.md`](docs/DEPLOY.md#2-ios-and-android-with-capacitor), which is written for
Capacitor 8.

Open <http://localhost:5173> and tap **Try it with sample data**. Demo mode runs entirely in the
browser against the invented fixtures, emulates the Zabbix API for every write, and ships three
scenarios (all clear, degraded, major), so you can click through every screen without a server.

The same demo opens from the sign-in form: **leave the server box empty** and sign in as `demo`
(or `ada`) with the password `demo`. That exists so the app can be reviewed - by Apple among others

- without handing out a real Zabbix server. Every other username still requires a server address.

### Connecting to a real Zabbix server in the browser

Zabbix sends no CORS headers, so a browser cannot call `api_jsonrpc.php` on another origin. The
web build therefore sends API calls to `/zabbix-proxy/` on its **own** origin and expects something to
forward them. In development that is the Vite dev server:

```sh
# apps/mobile/.env.local
VITE_ZABBIX_PROXY_TARGET=https://zabbix.example.com
# only for a lab server with a self-signed certificate:
# VITE_ZABBIX_PROXY_INSECURE=true
```

Restart `pnpm dev`, then sign in with your normal Zabbix URL, username and password. In production
the same rule goes on your reverse proxy - see [`docs/DEPLOY.md`](docs/DEPLOY.md). Native iOS and
Android builds call the server directly and need no proxy.

### Building for iOS and Android

The app is a Capacitor project. In short:

```sh
pnpm build                                        # web assets -> apps/mobile/dist
pnpm --filter @allclear/mobile exec cap add ios   # once
pnpm --filter @allclear/mobile exec cap add android
pnpm --filter @allclear/mobile exec cap sync
pnpm --filter @allclear/mobile exec cap open ios  # or: android
```

Change the bundle id (`com.austind9999.allclear` in `apps/mobile/capacitor.config.ts`) to your own
before you add the native projects. Signing, capabilities (push and time-sensitive), Firebase for
Android, and distribution - the public App Store, TestFlight, Apple Business Manager and Microsoft
Intune - are covered step by step in [`docs/DEPLOY.md`](docs/DEPLOY.md).

**A fork needs its own bundle id for a reason beyond uniqueness.** APNs addresses a push to the
bundle id it was signed for, so the relay that serves this App Store build can only be the one
holding _its_ APNs key. Running your own relay means shipping your own app - which is exactly what
the licence invites, and the only route that does not depend on someone else's infrastructure.

## Push notifications

Zabbix cannot reach APNs or FCM, so an optional relay does. After sign-in the app registers its
device token with the relay together with the Zabbix server it belongs to; the relay verifies the
session against **that** server, so it has no accounts of its own. A Zabbix **webhook media type**
(`zabbix/allclear-media-type.yaml`) posts problem events to the relay with a per-deployment secret,
and the relay forwards them to APNs or FCM. Each device uploads its per-severity switches when it
registers, and the relay applies them **before** it sends, so a switched-off severity means no
push is generated at all. Filtering used to run on the phone from a silent push, but
`@capacitor/push-notifications` cannot receive one on iOS, so the preferences were never consulted
there; moving the decision to the relay is what makes the Settings screen true on the transport
that actually delivers. Silencing by time of day is deliberately not an app setting: the phone's
Focus mode does that, for every notification the relay sends.

The payload's `status` travels with it, so a recovery reads _"Resolved - KXYZ"_ rather than
repeating the severity of the problem that just cleared. The webhook's optional `boardHint` names
the board when the phone has not polled that host yet.

That is the honest reading of "enforced on the device", and it has a price: a silent push depends
on the app being woken, which iOS throttles in Low Power Mode and skips entirely for an app the
user force-quit. Deployments that would rather guarantee the page set `RELAY_VISIBLE_ALERTS=true`
and get OS-drawn alerts the device can no longer suppress. A new Disaster problem is Time Sensitive,
so it breaks through Focus modes; everything else respects them. Per-user routing stays in Zabbix actions either way; the
trade-off is spelled out in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#divergences-from-the-handoff) and
[`services/push-relay/README.md`](services/push-relay/README.md#42-silent-pushes-and-the-delivery-trade-off).

**When Zabbix itself is the outage.** Everything above begins at Zabbix, and the relay's own health
is watched _from_ Zabbix - so the one failure this chain cannot report is Zabbix being down. An
optional second source closes that gap: [Uptime Kuma](https://github.com/louislam/uptime-kuma),
running somewhere else entirely, posts to `POST /notify/uptime-kuma` and the relay delivers to the
devices already registered under that Zabbix identity. It is deliberately **not** a second
general-purpose alert source. A monitor reaches a phone only by being named in one of two
allowlists held in the relay's environment: `UPTIME_KUMA_EAS_MONITORS`, whose down-beats may ring
through a silenced phone, and `UPTIME_KUMA_MONITORS`, which pierces a Focus mode and stops there.
Anything on neither list is accepted and dropped. Both fail closed, and neither can be widened from
inside the app - which is the condition Apple granted the Critical Alerts entitlement on. Setup is
in
[`services/push-relay/README.md`](services/push-relay/README.md#12-the-uptime-kuma-backstop).

Deploying the relay (Docker, env vars, APNs key, FCM service account) is in
[`docs/DEPLOY.md`](docs/DEPLOY.md#the-push-relay); importing the media type and the example action
with its 10-minute escalation step is in [`docs/ZABBIX.md`](docs/ZABBIX.md#push-media-type-and-action).

## Configuration

Everything deployment-specific is user data, kept on the device and exportable:

| What         | Where                                                                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Boards       | [`config/boards.example.json`](config/boards.example.json) shows the schema; edit in-app under Settings → Boards; **Export JSON** / **Import JSON** to move between devices or keep in your own repo |
| Device kinds | [`config/kinds.json`](config/kinds.json) - the default regex rules; editable                                                                                                                         |
| Preferences  | Per-severity push switches and poll interval - in Settings. Silencing by time of day is the phone's Focus mode, not an app setting                                                                   |
| Dev proxy    | `VITE_ZABBIX_PROXY_TARGET` (and `VITE_ZABBIX_PROXY_INSECURE`) in `apps/mobile/.env.local`                                                                                                            |
| Proxy path   | `VITE_ZABBIX_PROXY_PATH` - the prefix your reverse proxy forwards to Zabbix in production web builds; default `/zabbix-proxy`                                                                        |
| Relay URL    | `VITE_PUSH_RELAY_URL` - base URL of your push relay at build time; unset means no push registration                                                                                                  |
| Push relay   | Environment variables on the relay container - see `docs/DEPLOY.md`                                                                                                                                  |

Files matching `*.private.*` are git-ignored, but keep a deployment's real boards **outside** the
checkout altogether - export them from Settings → Boards and store them in your own private
repository. `pnpm check:private` fails if such a file turns up in the working tree, because an
ignored file is one `git add -f`, one `git stash -u` or one zip of the folder away from being
published.

## Project layout

```
allclear/
  apps/mobile/               React 19 + TypeScript + Vite PWA, wrapped with Capacitor (iOS + Android)
  packages/zabbix-client/    typed JSON-RPC client for Zabbix 6.0+, version shims, in-memory demo transport
  services/push-relay/       Fastify service: Zabbix webhook -> APNs / FCM (Docker image)
  zabbix/                    importable webhook media type + example action with escalation
  config/                    boards.example.json, kinds.json
  scripts/                   make-icons.mjs (regenerates the PWA icons), check-no-private-data.mjs
  docs/                      ARCHITECTURE.md, DEPLOY.md, ZABBIX.md, screenshots/
```

Root scripts (each calls its tool directly; CI runs the same ones):

| Script                        | Does                                               |
| ----------------------------- | -------------------------------------------------- |
| `pnpm dev`                    | Vite dev server for the app on port 5173           |
| `pnpm dev:relay`              | push relay with reload                             |
| `pnpm typecheck`              | `tsc` for every package                            |
| `pnpm lint`                   | ESLint                                             |
| `pnpm format:check`           | Prettier, read-only (`pnpm format` writes)         |
| `pnpm test`                   | Vitest across all workspace projects               |
| `pnpm build`                  | web build to `apps/mobile/dist` + relay to `dist/` |
| `pnpm check:private`          | no organisation data, no `*.private.*` in the tree |
| `pnpm check`                  | all of the above                                   |
| `node scripts/make-icons.mjs` | regenerate `icon-192.png` and `icon-512.png`       |

## Contributing

Bug reports, documentation fixes and pull requests are welcome. Please read
[`CONTRIBUTING.md`](CONTRIBUTING.md) first - in particular the rule that **no organisation-specific
data** (real host names, addresses, call signs, people, server URLs) may appear anywhere in the
repository, and the design-fidelity rules for UI work. Security issues go through
[`SECURITY.md`](SECURITY.md). The architecture and the contracts each layer keeps are described in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Licence

[MIT](LICENSE). Zabbix is a trademark of Zabbix LLC; this project is not affiliated with Zabbix.
Icons are [Phosphor](https://phosphoricons.com/) (MIT); the typeface is
[Inter](https://rsms.me/inter/) (OFL).
