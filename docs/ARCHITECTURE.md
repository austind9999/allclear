# Allclear architecture

Allclear answers one question in the first 100 px of the screen: _is everything OK right now?_ Then it lets on-call staff work problems (acknowledge, message, suppress, change severity, close), browse hosts and put hosts into maintenance. It has **no backend of its own** except an optional, self-hostable push relay. Every write goes through the Zabbix API with the user's own account, so Zabbix permissions apply as-is and the desktop frontend and the app always agree.

## Repository layout

```
allclear/
  apps/mobile/               React 19 + TypeScript + Vite PWA, wrapped with Capacitor 8 (iOS + Android)
  packages/zabbix-client/    typed JSON-RPC client for Zabbix 6.0+, version shims, in-memory demo transport
  services/push-relay/       Fastify service: Zabbix webhook -> APNs / FCM (Docker image)
  zabbix/                    importable webhook media type + example action with escalation
  config/                    boards.example.json, kinds.json (the roll-up rules; editable in-app)
  scripts/                   make-icons.mjs (regenerates the PWA icons; Node only, no dependencies)
  docs/                      this file, DEPLOY.md, ZABBIX.md, screenshots/
```

pnpm workspaces; every package is TypeScript with `strict` on. `pnpm check` runs typecheck, lint, tests and build for everything.

## Data flow

```
Zabbix API  <-- JSON-RPC (Transport) -->  @allclear/zabbix-client  -->  store (zustand)  -->  model.derive()  -->  screens
                                                 ^                          |
                                    demo transport (fixtures)    persistence: boards, kinds, prefs (Preferences)
                                                                             session id (Secure Storage / keychain)
```

1. **Transport** - the client needs one primitive: `post(url, body, headers)`. Web builds use `fetch` through a reverse proxy (Zabbix sends no CORS headers); native builds use Capacitor HTTP; tests and demo mode use the in-memory demo transport, which emulates the Zabbix API over the sample fixtures and mutates its state on writes.
2. **Client** (`packages/zabbix-client`) - typed methods matching the _Zabbix API mapping_ in `docs/ZABBIX.md`. Normalises wire shapes (`Zbx*`, all strings) into domain types (`Problem`, `Host`, `Session`...). Shims 6.0 vs 7.x differences (`selectGroups`/`selectHostGroups`, body `auth`/`Authorization: Bearer`).
3. **Store** (`apps/mobile/src/store`) - one zustand store. Auth state machine (`boot -> locked | signin -> authenticating -> loading -> denied | app`), polling (problems every 30 s, hosts every 5 min, host detail on demand), optimistic writes with toast + Undo and revert on error, local persistence of boards/kinds/prefs, session id in the OS keychain (never the password).
4. **Model** (`apps/mobile/src/model`) - pure functions. `derive()` turns hosts + problems + boards + kinds into everything the screens show: host and board status, headline, severity counts, timeline. Never stored; recomputed per poll.
5. **Screens** read `useStore` and `useDerived()`, call store actions, and never talk to the client directly.

## The roll-up model

A **board** is `{ id, name, groups: string[], kinds: string[], pattern?: string, air: boolean }`.

- A host belongs to the **first** board whose `groups` intersect the host's host groups **or** whose `kinds` include the host's kind.
- `pattern` is a **fallback only**: a case-insensitive regex on the host name that claims a host **no** board matched by group or kind.
- Hosts matching nothing land in the automatic **Unassigned hosts** board.
- Board status = worst severity among its hosts' problems, **excluding suppressed problems and hosts in maintenance**. The same rule drives the headline, the severity counts and every status dot. Information-level problems never make a host unhealthy.
- `air: true` boards render as tiles in **On air**; the rest form the **Infrastructure** list.

A host's **kind** (device class) is derived from `"<host name> <template names>"` by the ordered regex rules in `config/kinds.json`; first match wins, otherwise `Other`. The shipped rules use broadcast vocabulary (transmitters, STL, UPS...) as a _default_; they are user data and editable.

Fresh install default: **one board per Zabbix host group**, none on air.

## Contracts (what each layer promises)

| File                                  | Owns                                                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `packages/zabbix-client/src/types.ts` | wire types, domain types, `Transport`, `ZabbixClient` interface, error classes                           |
| `apps/mobile/src/model/types.ts`      | `Board`, `KindRule`, `Prefs`, and every derived view (`HostView`, `BoardView`, `ProblemView`, `Derived`) |
| `apps/mobile/src/model/index.ts`      | the pure function surface (`derive`, `assignBoards`, `kindOf`, `searchHosts`, formatting)                |
| `apps/mobile/src/store/types.ts`      | `AppState` + `AppActions`; `store/hooks.ts` adds `useDerived()` and `useBackLabel()`                     |
| `apps/mobile/src/components/*`        | design-system primitives and shared rows; screens compose them                                           |
| `apps/mobile/src/styles/tokens.css`   | the Nocturne design tokens - the only place colours, radii and type live                                 |

## Severity

Zabbix `0 Not classified · 1 Information · 2 Warning · 3 Average · 4 High · 5 Disaster`. The app shows five keys (`disaster high average warning info`); Not classified is listed under Information and hidden from the counts. Severity is never conveyed by colour alone - the word always accompanies the colour.

## Assignment without a native field

Zabbix has no "assignee" on an event. Allclear writes an acknowledgement message `@assign <username> — <display name>` (action 4) and parses it back; the latest `@assign` wins. Messages that start with `@assign` are hidden from the Messages list.

## Push

Zabbix cannot talk to APNs/FCM directly, so the optional relay does:

1. After sign-in the app registers `{ deviceToken, platform, zabbixServer, sessionid }` with the relay; the relay verifies the session against **that** Zabbix server via `user.checkAuthentication`, so it has no accounts of its own and can be shared safely.
2. A Zabbix **webhook media type** (`zabbix/allclear-media-type.yaml`) posts `{ eventid, hostname, severity, subject, message, status, recipient }` to `POST /notify` with a per-deployment secret. The action's "send to users" target is the Zabbix user, so per-user routing stays in Zabbix.
3. The relay sends a **silent** push - an APNs background push (`content-available: 1`, priority 5) or a data-only FCM message at Android priority `high` - carrying `eventid`, `hostname`, `severity`, `status` and the `subject` / `message` text. Nothing in it is drawable, so the OS shows nothing on its own.
4. The app wakes, runs the payload through the same filter as the in-app banner (`data/notifyFilter.ts`) and raises a local notification through `presentLocally` in `platform/push.ts` - on the channel `channelFor(severity)` picks, with an id derived from the event id so an update replaces the earlier card. If a per-severity switch says no, nothing is shown at all.
5. "Escalate unacknowledged Disaster after 10 min" is a Zabbix action escalation step, not app logic.

The per-severity switches are applied **by the relay**, from a copy of the preferences each device uploads when it registers. That is not where the design started: filtering used to run on the device, which only works if the device is woken, and `@capacitor/push-notifications` cannot receive an iOS silent push at all (its own README says so), so on iOS the device was never asked. Filtering server-side keeps the Settings screen truthful on the transport that actually delivers. The cost is that preferences leave the phone (see SECURITY.md). There is deliberately no quiet-hours window anywhere on this path: silencing by time of day is the phone's Focus mode. What a Focus does to a given notification depends on its interruption level, which `interruptionLevel()` in `severity.ts` sets: a **new Disaster problem** is `time-sensitive` and breaks through a Focus; everything else, recoveries included, is `active` and waits for it. The build carries the Time Sensitive entitlement (see `docs/DEPLOY.md` 2.3), which is what permits that level at all. Note that the interruption level only reaches the OS on a visible alert - on the silent default below, nothing in the payload carries it. A payload that carries a visible alert is drawn by the OS _before_ any app code runs and cannot be withdrawn, which is precisely why the default is silent.

The trade-off is delivery. A silent push only works if the app is woken, and neither platform promises that: iOS throttles background pushes in Low Power Mode or on a poor connection, and an iOS app the user force-quit from the app switcher runs no background handler at all, so nothing appears until the app is opened again (Android wakes a backgrounded app but not a force-stopped one). Critical Alerts are unavailable on this path too, though not for the reason it looks: `interruptionLevel` is a property of the notification content, so a locally raised notification can be `.critical` too (`@capacitor/local-notifications` sets it). What no code path can build is the _critical sound_, which is what actually rings through the mute switch - the relay constructs it for a visible push, and the local-notification plugin has no equivalent. The app does hold the Critical Alerts entitlement and does request `.criticalAlert` authorisation (`AppDelegate.swift`); what the silent path cannot do is use them. On the visible path the relay sends the critical sound, and only for a new Disaster on the EAS transmitter groups - `interruptionLevel()` returns `critical` when `APNS_CRITICAL` is on **and** the event is flagged `easCritical`, never for a Disaster elsewhere.

Deployments that would rather guarantee the page than depend on the app being woken set `RELAY_VISIBLE_ALERTS=true` on the relay; it then sends the old alert payload (APNs alert push with the severity's interruption level, FCM `notification` on a per-severity channel), the OS draws it without waking the app, and the device-side switches gate only the in-app banner. Both paths are covered by the relay's tests. See [`services/push-relay/README.md` section 4.2](../services/push-relay/README.md#42-silent-pushes-and-the-delivery-trade-off) and [Divergences from the handoff](#divergences-from-the-handoff).

## Divergences from the handoff

Where the shipped app deliberately differs from the design handoff, and why.

**On-air tiles.** The handoff prose describes a 2-column grid of 104 px tiles with a 24 px status word, unhealthy tiles spanning both columns and listing their problem hosts inline. The clickable prototype - the more precise of the two documents - uses a 3-column grid of 64 px tiles with a 15 px name and an 11 px `status · count` line, and leaves the problem-host list to the Infrastructure rows below. The prototype wins: a dozen boards fit above the fold, and the per-host roll-up stays in one place instead of two.

**Notification filtering is device-side by default, and that costs delivery guarantees.** The handoff has the per-severity switches (and, originally, an in-app quiet-hours window) suppressing the notification itself, which only a data-only push the app re-raises can do. The relay sends exactly that by default and the app guards against double-drawing, so the handoff's promise holds as written. What the handoff does not say is the price: delivery of a data-only message to a backgrounded or terminated app is best-effort on both platforms (iOS throttles background pushes and runs nothing for a force-quit app; Android will not wake a force-stopped one), and ringing a Disaster through an iOS Focus mode needs a visible alert, because that is the only payload whose interruption level the OS ever reads. Where missing a page is worse than drawing one at 03:00 - most on-call rotations, arguably - `RELAY_VISIBLE_ALERTS=true` restores visible alerts as a deployment choice rather than a silent default. The in-app quiet-hours window was later removed altogether: the phone's Focus mode does that job for every notification, and a second, app-specific clock could only disagree with it.

## Security and privacy

- Sign-in is `user.login` with the user's own credentials. Only the session id is stored, in the OS keychain (Capacitor Secure Storage); never the password. Biometric unlock gates the app on relaunch, and the prompt is raised automatically once the app is frontmost rather than waiting for a tap.
- The repository contains **no organisation-specific data**: the sample fixtures are invented; `*.private.json` and real host exports are git-ignored.
- The relay keeps device tokens (it needs them to send) plus the Zabbix server URL and username they belong to, verified once against that server. It never sees a password and stores only a hash of the session id.
