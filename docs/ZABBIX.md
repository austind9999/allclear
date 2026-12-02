# Allclear and the Zabbix API

Allclear is a client for the Zabbix JSON-RPC API at `{server}/api_jsonrpc.php`. It supports
**Zabbix 6.0 LTS and newer** (6.0, 6.4, 7.0, 7.2 and later) and needs nothing installed on the
server except, optionally, the webhook media type for push notifications. Every call is made with
the signed-in user's own account.

Contents

1. [API mapping](#api-mapping)
2. [Minimum permissions](#minimum-permissions)
3. [Version notes](#version-notes)
4. [Deep links](#deep-links)
5. [Push media type and action](#push-media-type-and-action)
6. [Troubleshooting](#troubleshooting)

---

## API mapping

The typed client lives in `packages/zabbix-client`; the table lists what each app action does on
the wire. Parameters are abbreviated; the client source is the reference.

| App action                     | Method and key parameters                                                                                                                                                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Detect version                 | `apiinfo.version` - sent **without** authentication; decides the shims below                                                                                                                                                                                                                                             |
| Sign in                        | `user.login { username, password, userData: true }` → `sessionid`, `userid`, `name`, `surname`, `roleid`, `type`. Only `sessionid` is kept (OS keychain).                                                                                                                                                                |
| Resume after relaunch          | `user.checkAuthentication { sessionid }` - a failure returns the app to the sign-in screen                                                                                                                                                                                                                               |
| Sign out                       | `user.logout`                                                                                                                                                                                                                                                                                                            |
| Host-access check              | `hostgroup.get { output: ['groupid','name'], with_hosts: true }` - an empty result shows **Access denied**                                                                                                                                                                                                               |
| Problems (every 30 s)          | `problem.get { output: 'extend', selectTags, selectAcknowledges, selectSuppressionData, recent: false, sortfield: ['eventid'], sortorder: 'DESC' }` then `trigger.get { triggerids, selectHosts, expandDescription: true, output: ['triggerid','description','manual_close','priority','url'] }`                         |
| Hosts (every 5 min)            | `host.get { output: ['hostid','host','name','status','maintenance_status','maintenanceid'], selectHostGroups (or selectGroups on 6.0), selectParentTemplates: ['name'], selectInterfaces: ['ip','dns','type','main'], filter: { status: 0 } }`                                                                           |
| Latest data (host screen)      | `item.get { hostids, output: ['itemid','name','lastvalue','lastclock','units','value_type'], monitored: true, sortfield: 'name' }` → three items chosen per device kind                                                                                                                                                  |
| 24-hour sparkline              | `history.get { itemids, history: <value_type>, time_from: now - 24h, output: 'extend', limit: 200 }`                                                                                                                                                                                                                     |
| Uptime 30 d                    | `trend.get { itemids, time_from: now - 30d, output: ['itemid','clock','num','value_min','value_avg','value_max'] }` on the host's availability item; hourly trends keep 30 days cheap                                                                                                                                    |
| Timeline (Problems → Timeline) | `event.get { source: 0, object: 0, time_from: <today 00:00>, output: 'extend', selectHosts: ['hostid','host','name'], select_acknowledges: 'extend', sortfield: ['clock'], sortorder: 'DESC', limit: 500 }` - problem starts, recoveries (linked to their problem event by `r_eventid`) and every acknowledgement action |
| Acknowledge                    | `event.acknowledge { eventids, action: 2, message? }`                                                                                                                                                                                                                                                                    |
| Un-acknowledge (Undo)          | `event.acknowledge { eventids, action: 16 }`                                                                                                                                                                                                                                                                             |
| Message                        | `event.acknowledge { eventids, action: 4, message }`                                                                                                                                                                                                                                                                     |
| Change severity                | `event.acknowledge { eventids, action: 8, severity: 0-5 }` - this event only; the trigger keeps its own                                                                                                                                                                                                                  |
| Suppress                       | `event.acknowledge { eventids, action: 32, suppress_until: <unix seconds> }`; `0` means indefinitely. Needs Zabbix >= 6.2 (`client.capabilities.manualSuppress`); on 6.0 the client refuses before calling                                                                                                               |
| Unsuppress                     | `event.acknowledge { eventids, action: 64 }`                                                                                                                                                                                                                                                                             |
| Close problem                  | `event.acknowledge { eventids, action: 1, message? }` - offered only when `trigger.manual_close == 1`                                                                                                                                                                                                                    |
| Assign                         | No native field exists. The app writes an acknowledgement message `@assign <username> — <display name>` (action 4) and parses it back; the latest `@assign` wins and such messages are hidden from the Messages thread                                                                                                   |
| Users (assign picker)          | `user.get { output: ['userid','username','name','surname'] }`                                                                                                                                                                                                                                                            |
| Put host in maintenance        | `maintenance.create { name: 'Allclear · <host> · <user>', active_since, active_till, maintenance_type: 0, hosts: [{ hostid }], timeperiods: [{ timeperiod_type: 0, start_date: active_since, period }] }` - "Until removed" uses a far-future `active_till`                                                              |
| End maintenance                | `maintenance.update { maintenanceid, hostids, active_till: now }` - `maintenance.update` **replaces** the host list, so the hosts have to be sent with it or Zabbix empties the maintenance window                                                                                                                       |
| Push registration (relay)      | The **relay**, not the app, calls `user.checkAuthentication { sessionid }` on the user's server to verify a device registration                                                                                                                                                                                          |

Action bit values combine: acknowledge + message = `6`, acknowledge + close = `3`. The app sends
them separately so each toast can say exactly what was written.

Severity map: `0 Not classified · 1 Information · 2 Warning · 3 Average · 4 High · 5 Disaster`. The
app shows five keys (Disaster, High, Average, Warning, Information); Not classified is listed under
Information and hidden from the counts.

Roll-up rule: board status, the headline, the severity counts and every status dot are computed
**excluding suppressed problems and hosts in maintenance** (`problem.suppressed == 1` or
`host.maintenance_status == 1`). Information-level problems never make a host unhealthy.

---

## Minimum permissions

Allclear does not need an administrator account. What a user can see and do in the app is exactly
what they can see and do in the Zabbix frontend.

| To...                                                  | The user needs                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign in at all                                         | A **user role** with _Access to API_ enabled (Administration → User roles → _API access_). If the role uses an API method allow list, include every method in the table above.                                                                                                      |
| See hosts and problems                                 | Membership of a **user group** with **Read** permission on the relevant host groups. No permitted host groups = the **Access denied** screen.                                                                                                                                       |
| Acknowledge, message, change severity, suppress, close | The role actions _Acknowledge problems_, _Add problem comments_, _Change severity_, _Suppress problems_ and _Close problems_ (Access to actions in the role). Read permission on the host is enough for these; Close additionally needs the trigger's _Allow manual close_ setting. |
| Put a host into maintenance or end it                  | User type **Admin** or **Super admin**, the role action _Create and edit maintenance_, and **Read-write** permission on the host's group. Without them Zabbix rejects `maintenance.create`; the app reverts the optimistic change and shows the write error.                        |
| Assign a problem to someone                            | The same as _Add problem comments_, plus `user.get` in the API allow list (the picker lists users)                                                                                                                                                                                  |
| Receive pushes                                         | A user **media** of type **Allclear push** with _Send to_ set to the user's **Zabbix username** - the relay matches registrations by username                                                                                                                                       |

A practical minimum for an on-call engineer: user type _User_, a role cloned from _User role_ with
API access plus the five problem actions, and a user group with Read on the host groups they look
after. Give _Admin_ type only to the people who really put hosts into maintenance.

---

## Version notes

The client calls `apiinfo.version` first (unauthenticated) and switches behaviour on the
`major.minor` it gets back.

| Topic                          | 6.0 LTS                          | 6.4                                      | 7.0 LTS                                               | 7.2 and newer                        |
| ------------------------------ | -------------------------------- | ---------------------------------------- | ----------------------------------------------------- | ------------------------------------ |
| Authentication                 | `auth` field in the request body | body `auth`, Bearer accepted             | both accepted; Allclear sends `Authorization: Bearer` | body `auth` **removed**; Bearer only |
| Host groups on `host.get`      | `selectGroups` → `groups`        | `selectHostGroups` → `hostgroups` (6.2+) | `selectHostGroups`                                    | `selectHostGroups`                   |
| Suppression by user            | **not available** (needs 6.2)    | `event.acknowledge` actions 32/64        | yes                                                   | yes                                  |
| `problem.get` suppression data | `selectSuppressionData`          | yes                                      | yes                                                   | yes                                  |
| Media type import              | Administration → Media types     | same                                     | Alerts → Media types                                  | Alerts → Media types                 |
| Templates on `host.get`        | `selectParentTemplates`          | same                                     | same                                                  | same                                 |

Things that stay the same across the range: `user.login` takes `username` (renamed from `user` in
5.4, so no shim is needed at 6.0+), `event.acknowledge` action bits, `maintenance.create` and
`trend.get`.

Version-specific pitfalls:

- **7.2 removed body authentication.** Sending `auth` in the body returns a parameter error, which
  older tools misread as bad credentials. Allclear uses the Bearer header for anything 7.0 or newer.
- **6.0 rejects `selectHostGroups`** with "unexpected parameter". The client sends `selectGroups`
  on 6.0 and reads whichever of `groups` / `hostgroups` comes back.
- **6.0 has no manual suppression.** `event.acknowledge` actions 32/64 and `suppress_until`
  arrived in 6.2. The client exposes this as `capabilities.manualSuppress` and refuses the call on
  an older server rather than sending something 6.0 rejects.
- **`apiinfo.version` must be called without a token.** Sending one is an error on every version.
- **Session lifetime** follows the user group's _Auto-logout_ setting. The app treats
  "Session terminated, re-login, please" / "Not authorised" as an expired session and returns to the
  sign-in screen (server URL and username prefilled; the password was never stored).

---

## Deep links

"Open in Zabbix" opens the frontend in the system browser (or the Zabbix app if one handles the
URL). Formats, with `{server}` the configured URL without trailing slash:

| Target      | URL                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| Problem     | `{server}/tr_events.php?triggerid={triggerid}&eventid={eventid}`                                          |
| Host        | `{server}/zabbix.php?action=host.view&filter_set=1&filter_name={host}` (host technical name, URL-encoded) |
| Latest data | `{server}/zabbix.php?action=latest.view&filter_set=1&hostids[]={hostid}`                                  |

These work on 6.0 through 7.x. If your frontend sits under a sub-path (`https://example.com/zabbix`),
enter that full URL as the server on the sign-in screen; both the API path and the links derive
from it.

Inbound: a push notification carries `eventid`; tapping it opens **Problem detail** for that event
(or the Problems tab if the event has already resolved).

---

## Push media type and action

Zabbix cannot reach APNs or FCM itself, so a webhook media type posts to your self-hosted relay
(deployment in [`DEPLOY.md`](DEPLOY.md#4-the-push-relay)). Per-user routing stays in Zabbix: the
action sends to users, the media's _Send to_ is the Zabbix username, and the relay only forwards
to devices that user registered from the app.

### 1. Import the media type

1. Generate a secret once - `openssl rand -hex 32` - and give it to the relay as
   `ALLCLEAR_WEBHOOK_SECRET`.
2. In Zabbix add three global macros (Administration → General → Macros on 6.x, Administration →
   Macros on 7.x):

   | Macro                   | Value                                 | Notes                                                                                          |
   | ----------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------- |
   | `{$ALLCLEAR.RELAY_URL}` | `https://push.example.com`            | **Base URL** of the relay, no trailing slash and no path: the webhook script appends `/notify` |
   | `{$ALLCLEAR.SECRET}`    | the relay's `ALLCLEAR_WEBHOOK_SECRET` | Set the type to _Secret text_                                                                  |
   | `{$ZABBIX.URL}`         | `https://zabbix.example.com`          | The URL users type on the sign-in screen; lets one relay serve several Zabbix servers          |

3. Import `zabbix/allclear-media-type.yaml` (6.x: Administration → Media types → Import;
   7.x: Alerts → Media types → Import). The media type is named **Allclear push**.
4. Open it. Nothing needs editing: its `relay_url`, `secret` and `server` parameters already
   reference the three macros above, and the rest are event macros. Use **Test** to send a sample;
   the relay answers `200` with `{ sent, failed }` when it accepted the message (a test recipient
   with no registered devices is still a success with `sent: 0`), `401` when the secret does not
   match.

The webhook posts JSON to `{$ALLCLEAR.RELAY_URL}/notify` with `eventid`, `hostname`, `severity`,
`subject`, `message`, `status` (`PROBLEM` / `RESOLVED` / `UPDATE`, derived from `{EVENT.VALUE}` and
`{EVENT.UPDATE.STATUS}`), `recipient` (`{ALERT.SENDTO}`) and optionally `server` (`{$ZABBIX.URL}`,
so one relay can serve several servers) and `boardHint`. The header `x-allclear-secret` carries the
secret.

`server` is optional but worth sending: without it the relay scopes delivery to its
`ALLOWED_ZABBIX_SERVERS`, and with neither set it matches the recipient on every registered origin.
See `zabbix/README.md`.

### 2. Give each user a media

Users → the user → _Media_ → _Add_: type **Allclear push**, _Send to_ = the user's Zabbix
**username** (exactly as they sign in with), _Use if severity_ as you like - the phone applies its
own per-severity switches on top (silencing by time of day is the phone's Focus mode). The username is the only thing the relay uses to
find that user's devices, so "Send to" must not be an email address or a display name.

### 3. Create the action

**Zabbix cannot import actions.** Configuration export/import covers host groups, templates, hosts,
maps, images and media types only, on 6.0 and 7.x alike. `zabbix/allclear-action.example.yaml` is
therefore the example trigger action `Allclear · notify on-call` written out as an `action.create`
API request; create the action either by copying its settings in the frontend or by posting the
file to the API. [`zabbix/README.md`](../zabbix/README.md#52-the-action) walks through both routes,
including the `yq`/`curl` one-liner that fills in the media type and user group ids.

By hand: _Configuration → Actions → Trigger actions_ (6.x) or _Alerts → Actions → Trigger actions_
(7.x) → **Create action**, then:

| Tab                 | Setting                                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Action              | Name `Allclear · notify on-call`; condition _Trigger severity is greater than or equals **Warning**_ (raise it to page less); Enabled  |
| Operations          | Default operation step duration `600`; tick _Pause operations for suppressed problems_ and _Notify about cancelled escalations_        |
| Operations → 1      | Steps `1 - 1`, duration `600`, _Send message to user groups_ → your on-call group, _Send only to_ → **Allclear push**, default message |
| Operations → 2      | Steps `2 - 2`, duration `0`, same recipients and media, **Conditions → Event is not acknowledged**                                     |
| Recovery operations | _Send message to user groups_ → the same group, _Send only to_ → **Allclear push**, default message                                    |
| Update operations   | Same again (optional - skip it if acknowledgement traffic is noisy)                                                                    |

That encodes the "escalate unacknowledged problems after 10 minutes" rule the app advertises in
Settings:

| Step | Duration | Operation                                                               | Operation condition           |
| ---- | -------- | ----------------------------------------------------------------------- | ----------------------------- |
| 1    | 600 s    | Send message to the on-call user group via **Allclear push**            | -                             |
| 2    | 0        | Send message to the same (or an escalation) group via **Allclear push** | **Event is not acknowledged** |

- _Step duration 600_ means step 2 runs 10 minutes after step 1. Acknowledging in the app (or in
  the frontend) inside those 10 minutes stops step 2 because of its _Event is not acknowledged_
  condition. This is a Zabbix escalation, not app logic, so it works even when every phone is off.
- Tick **Pause operations for suppressed problems** so a problem suppressed from the app (or in
  maintenance) does not page anyone.
- The **recovery operation** sends the same media with `status = RESOLVED`; the relay forwards it
  and the phone replaces the earlier alert with a resolved notice.
- For a Disaster-only escalation, duplicate the action with the condition _Trigger severity equals
  Disaster_ and a shorter step 1.

The relay de-duplicates by `eventid` + `status` + `recipient` inside a short window, so a user who
belongs to both groups receives one push per step, not two.

---

## Troubleshooting

**"Not authorised" or the app keeps returning to the sign-in screen.**
The session expired or was terminated. Causes: a short _Auto-logout_ on the user group; a Zabbix
upgrade (sessions are invalidated); signing in to the same account from several devices when
_Session limit_ is configured; or, on 7.2+, a proxy that strips the `Authorization` header (see the
nginx example in `DEPLOY.md` - `proxy_pass_request_headers on`). Sign in again; if it happens every
few minutes, check the group's auto-logout value.

**CORS errors in the web build ("Failed to fetch", "blocked by CORS policy").**
Zabbix sends no CORS headers, so a browser must never call `api_jsonrpc.php` on another origin. The
web build posts to `/zabbix-proxy/api_jsonrpc.php` on **its own** origin: in development set
`VITE_ZABBIX_PROXY_TARGET` in `apps/mobile/.env.local` and restart `pnpm dev`; in production add the
reverse-proxy rule from `DEPLOY.md`. A `404` on that path means the rule is missing or the prefix
differs from `VITE_ZABBIX_PROXY_PATH`. Native builds are unaffected.

**"Signed in, but this account can't see any hosts" (Access denied).**
`hostgroup.get` with `with_hosts: true` returned nothing. The user is not in a user group with Read
permission on any host group that contains hosts. The fix is on the Zabbix side (user group
permissions); the **Request access** button on that screen only signals the request - it does not
change anything in Zabbix.

**LDAP or SAML users cannot sign in.**

- Every account, including LDAP-authenticated ones, needs a role with _API access_ enabled. The
  frontend working does not imply API access.
- LDAP: the user must exist in Zabbix (created manually or by JIT provisioning on 6.4+) and the
  server-side LDAP settings must be enabled; `user.login` then authenticates against LDAP.
- SAML: the JSON-RPC API has no browser redirect flow, so accounts that authenticate **only** through
  SAML cannot use `user.login`. Give those users an internal password or an LDAP-backed account for
  API use, or create a dedicated on-call account.
- Multi-factor authentication (7.0+) applies to the frontend; API sign-in with a password still
  works when the user's group allows it.

**Maintenance fails with "Couldn't write to Zabbix" or "No permissions".**
`maintenance.create` needs user type Admin or Super admin, the _Create and edit maintenance_ role
action and Read-write permission on the host's group. The app reverts the optimistic change and
offers a retry; the rest of the app works with a plain _User_.

**Close problem is missing on a problem.**
Only triggers with _Allow manual close_ enabled can be closed by hand (`manual_close = 1`). Enable
it on the trigger or the template, or let the trigger resolve on its own.

**Pushes do not arrive.**

1. `GET /healthz` on the relay shows `apns` / `fcm` true for the platform you are testing.
2. The user's media _Send to_ equals their Zabbix **username**, and the action fired
   (Monitoring → Problems → the problem's actions column shows the Allclear push step).
3. The device registered: sign out and in again on the phone with `VITE_PUSH_RELAY_URL` set in the
   build; the relay log shows `POST /devices` with `200` (`403` means the Zabbix server is not in
   `ALLOWED_ZABBIX_SERVERS` or the session could not be verified against it).
4. On iOS a debug build talks to the APNs **sandbox** - run the relay with `APNS_PRODUCTION=false`
   for it, and `true` for TestFlight and store builds.
5. A per-severity switch on the phone may be filtering the notification, or the phone is in a
   Focus mode; the Settings screen shows which switches are on.

**Numbers differ from the frontend.**
Allclear excludes suppressed problems and hosts in maintenance from every count and status, and
hides Not classified from the severity row. The Problems → Acked list shows what was excluded.
