# Zabbix configuration for Allclear push

Everything Zabbix needs to page Allclear users lives in this folder:

| File                           | What it is                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `allclear-media-type.yaml`     | Importable **webhook media type** `Allclear push` (export format 6.0; imports on 6.0 LTS and every later release)                        |
| `allclear-action.example.yaml` | Example **trigger action** `Allclear · notify on-call` with a 10-minute unacknowledged escalation, as an `action.create` request in YAML |
| `allclear-relay-template.yaml` | Importable **template** `Allclear push relay` that polls the relay's own `/healthz` and alerts when pushes are dead - see section 6      |

The relay the media type posts to is documented in [`../services/push-relay/README.md`](../services/push-relay/README.md).
Every name below is invented (`zabbix.example.com`, `push.example.com`, `ada.dawson`); substitute your own.

**How routing works, in one paragraph.** A Zabbix action sends a message to users or user
groups. For each user, Zabbix runs the webhook once per media of type `Allclear push` that the
user has, with `{ALERT.SENDTO}` set to the media's _Send to_ field. The relay looks up devices
registered for that exact Zabbix **username** on the Zabbix server named by `{$ZABBIX.URL}` and
pushes to each of them. Who gets paged, when, and how often is therefore decided entirely in
Zabbix; the app only registers phones and lets people acknowledge. Users without a registered
phone are skipped and the alert still counts as delivered (`{"sent":0,"failed":0}`).

## 1. Prerequisites

- The relay is running and reachable **from the Zabbix server host** over HTTPS (the webhook runs
  on `zabbix_server`, not on the frontend or a proxy). `curl https://push.example.com/healthz`
  from that host must return `{"ok":true,...}`.
- You know the relay's `ALLCLEAR_WEBHOOK_SECRET`.
- The users who should be paged have signed in to the Allclear app at least once (that is when a
  phone registers with the relay).

## 2. Global macros

_Administration → General → Macros_ (6.x) or _Administration → Macros_ (7.x). Add:

| Macro                   | Value                                 | Notes                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{$ALLCLEAR.RELAY_URL}` | `https://push.example.com`            | Base URL of the relay, no trailing slash. The script appends `/notify` (a value that already ends in `/notify` is accepted too).                                                                                                                    |
| `{$ALLCLEAR.SECRET}`    | the relay's `ALLCLEAR_WEBHOOK_SECRET` | Set the type to **Secret text**. Same characters, no surrounding whitespace.                                                                                                                                                                        |
| `{$ZABBIX.URL}`         | `https://zabbix.example.com`          | The URL users type on the app's sign-in screen. Only the origin (scheme, host, port) is compared, so `https://zabbix.example.com/zabbix` matches as well. Zabbix's own media types (Slack, Teams, ...) use the same macro, so it may already exist. |

`{$ZABBIX.URL}` is what lets one relay serve several Zabbix servers: the same username on two
servers is two different people to the relay.

Leaving it out is supported, but understand what the relay then does. With no `server` in the
request it scopes delivery to the relay's `ALLOWED_ZABBIX_SERVERS`; if that is unset too, it
matches the recipient on **every** registered origin and logs a warning. That is harmless with one
server and wrong with two. Set this macro, or set the relay's allowlist - ideally both.

## 3. Import the media type

1. _Administration → Media types_ (6.x) or _Alerts → Media types_ (7.x) → **Import** (top right).
2. Choose `allclear-media-type.yaml`, tick _Create new_ and _Update existing_ under _Media types_,
   click **Import**.
3. Open **Allclear push**. Nothing needs editing: `relay_url`, `secret` and `server` reference the
   macros above, the rest are event macros. Leave `Attempts`/`Attempt interval` at their defaults
   (3 / 10s) so a relay restart does not lose a page; the relay de-duplicates retries.

The same import works through the API if you prefer (`configuration.import`, `format: "yaml"`,
`rules: { mediaTypes: { createMissing: true, updateExisting: true } }`, `source:` the file contents).

### Verify with Test

On the media types list click **Test** in the Allclear push row. Fill the parameters with real
sample values - any `{...}` left in a field is sent literally and the relay rejects it with a clear
message:

| Parameter                         | Test value                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------ |
| `relay_url` / `secret` / `server` | Leave as they are if the dialog resolved the macros; otherwise paste the real values |
| `eventid`                         | `90001` (any digits; change it for a second test - see de-duplication below)         |
| `hostname`                        | `KXYZ transmitter`                                                                   |
| `severity`                        | `4`                                                                                  |
| `subject`                         | `High — KXYZ transmitter`                                                            |
| `message`                         | `Reflected power above 5 %`                                                          |
| `status`                          | `1`                                                                                  |
| `update_status`                   | `0`                                                                                  |
| `recipient`                       | a Zabbix **username** that has signed in to the app, e.g. `ada.dawson`               |

Expected: _Media type test successful_ with response `{"sent":1,"failed":0}` (or `"sent":0` when
that user has no registered phone) and a notification on the phone within a few seconds. The
relay drops an identical `eventid` + `status` + `recipient` inside 60 seconds, so a second test
right away returns `"sent":0` - change `eventid` between tests.

## 4. Give each user a media

_Administration → Users_ (6.x) or _Users → Users_ (7.x) → the user → **Media** tab → **Add**:

- **Type**: `Allclear push`
- **Send to**: the user's Zabbix **username**, exactly as they sign in (`ada.dawson`, not an email
  address or display name). This is the only thing the relay matches on.
- **When active** and **Use if severity**: as you like. The phone applies its own per-severity
  switches on top (and Focus mode handles time of day), so most teams leave all severities ticked here.

Zabbix only notifies a user about hosts that user can **read**. If a user's groups have no
permission on the host that raised the problem, no webhook runs for them, whatever the action says.

## 5. Create the user group and the action

### 5.1 User group `On-call`

_Administration → User groups_ (6.x) or _Users → User groups_ (7.x) → **Create user group**:
name `On-call`, add the people on the rota, and on the _Permissions_ tab give the group at least
**Read** on the host groups they look after. Or, through the API:

```json
{
  "jsonrpc": "2.0",
  "method": "usergroup.create",
  "id": 1,
  "auth": "<api token>",
  "params": {
    "name": "On-call",
    "users": [{ "userid": "3" }, { "userid": "4" }],
    "rights": [{ "permission": 2, "id": "<host group id>" }]
  }
}
```

### 5.2 The action

Zabbix cannot import actions (in any version), so `allclear-action.example.yaml` is the action
written out as an `action.create` request. Use it either way:

**In the frontend** - _Configuration → Actions → Trigger actions_ (6.x) or
_Alerts → Actions → Trigger actions_ (7.x) → **Create action**, and copy from the file:

| Tab                 | Setting                                                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Action              | Name `Allclear · notify on-call`; condition **Trigger severity is greater than or equals Warning** (raise to Average or High to page less); Enabled             |
| Operations          | _Default operation step duration_ `600` (10 minutes); tick **Pause operations for suppressed problems**; tick _Notify about cancelled escalations_              |
| Operations → 1      | Steps `1 - 1`, step duration `600`, _Send message to user groups_ → `On-call`, _Send only to_ → `Allclear push`, default message                                |
| Operations → 2      | Steps `2 - 2`, step duration `0` (default), same recipients and media, **Conditions → Event is not acknowledged**                                               |
| Recovery operations | _Send message to user groups_ → `On-call`, _Send only to_ → `Allclear push`, default message (or **Notify all involved** when step 2 targets a different group) |
| Update operations   | _Send message to user groups_ → `On-call`, _Send only to_ → `Allclear push`, default message (optional - skip it if acknowledgement traffic is noisy)           |

**Through the API** - fill in the two ids and post the file as JSON. With `yq` (v4) and `curl`:

```sh
MT=$(curl -s https://zabbix.example.com/api_jsonrpc.php -H 'content-type: application/json-rpc' \
  -d '{"jsonrpc":"2.0","method":"mediatype.get","id":1,"auth":"'"$ZBX_TOKEN"'","params":{"output":["mediatypeid"],"filter":{"name":"Allclear push"}}}' \
  | yq -p=json '.result[0].mediatypeid')
UG=$(curl -s https://zabbix.example.com/api_jsonrpc.php -H 'content-type: application/json-rpc' \
  -d '{"jsonrpc":"2.0","method":"usergroup.get","id":1,"auth":"'"$ZBX_TOKEN"'","params":{"output":["usrgrpid"],"filter":{"name":"On-call"}}}' \
  | yq -p=json '.result[0].usrgrpid')

sed "s/REPLACE_MEDIATYPEID/$MT/g; s/REPLACE_USRGRPID/$UG/g" allclear-action.example.yaml \
  | yq -o=json ".auth = \"$ZBX_TOKEN\"" \
  | curl -s https://zabbix.example.com/api_jsonrpc.php -H 'content-type: application/json-rpc' -d @-
```

`ZBX_TOKEN` is an API token (_Administration → General → API tokens_ on 6.0; _Users → API tokens_ on
7.x) or a `user.login` session id. On 7.2 and newer, drop `.auth` and send the token as
`-H "Authorization: Bearer $ZBX_TOKEN"` instead. Python users can replace `yq` with
`python3 -c 'import sys,yaml,json; print(json.dumps(yaml.safe_load(sys.stdin)))'`.

### 5.3 What the escalation does - and what it does not

- **Step 1** runs the moment the problem event is created. **Step 2** runs 600 seconds later
  _only if the problem is still not acknowledged_: Zabbix checks the operation condition when the
  step becomes due and **skips** the operation otherwise. Acknowledging in the app, in the
  frontend, or through the API all count.
- **Pause operations for suppressed problems** means a problem in maintenance, or suppressed from
  the app, **pauses** the escalation instead of paging; it resumes when the suppression ends.
- The 10-minute rule is executed by `zabbix_server`. The app does not re-send, snooze or escalate
  anything, so the rule holds when every phone is off, in Do Not Disturb or out of coverage.
- The relay de-duplicates by `eventid` + `status` + `recipient` for 60 seconds, so a user who is in
  two notified groups still gets one push per step.
- Change the severity condition, the step length or the target group of step 2 freely; nothing in
  the app depends on them. For a "Disaster only, escalate after 3 minutes" variant, clone the
  action with condition _Trigger severity equals Disaster_ and step 1 duration `180`.

## 6. Monitor the relay itself

Sections 1–5 make Zabbix page a phone. Nothing so far makes Zabbix watch the thing doing the
paging, and that is the one gap worth closing before people start relying on it: **if the relay
dies, no push is sent and nothing says so.** The silence looks exactly like a quiet night.

### 6.1 Import and attach

1. _Data collection → Templates → Import_. Tick _Create new_ and _Update existing_ for Templates,
   Template groups and Value maps. The file is written to **export format 6.0**, which Zabbix reads
   forward - verified by importing it unchanged on **8.0**, so there is no need to bump the format.
2. **Attach `Allclear push relay` to a host.** Importing alone collects nothing; the template only
   starts polling once a host carries it. Create a host named after the relay
   (`push.example.com` reads best in alerts), set _Templates_ to **Allclear push relay**, and
   leave the interface list **empty** - HTTP agent items do not use a host interface. Choose the
   host group with 6.3 in mind.
3. It reuses the `{$ALLCLEAR.RELAY_URL}` macro from section 2, so there is nothing else to set.

One HTTP agent item fetches `GET /healthz` once a minute; everything else is a dependent item off
that single response, so the relay is polled once a minute in total. Within about two minutes
_Monitoring → Latest data_, filtered to the host, should show **15 items with values** and none
unsupported. If `/healthz raw` is unsupported, its error text distinguishes a bad macro from a
DNS, TLS or firewall problem between the Zabbix server and the relay.

### 6.2 What it watches

| Trigger                                             | Severity | What it means                                                                                                                      |
| --------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Not answering `/healthz`                            | High     | Three polls in a row returned nothing usable. **No push from this Zabbix server is reaching anyone** until it clears.              |
| APNs not configured                                 | High     | Answering 200, but the signing key did not load - every push to an iPhone is dropped. Usually an expired or missing `.p8`.         |
| Zabbix server allowlist is not set                  | Average  | `ALLOWED_ZABBIX_SERVERS` is empty, so any server may register devices. Expected on a public relay, otherwise lost in a redeploy.   |
| Critical Alerts enabled but no host group qualifies | Warning  | `APNS_CRITICAL=true` with an empty `EAS_HOST_GROUPS`: no event can qualify, so every Disaster silently goes out as Time Sensitive. |
| Uptime Kuma armed but no monitor can reach a device | Warning  | `UPTIME_KUMA_SECRET` is set but both allowlists are empty, so every Uptime Kuma alert is answered 200 and dropped.                 |
| Uptime Kuma armed but nobody receives               | Warning  | `UPTIME_KUMA_RECIPIENTS` is empty. Alerts are accepted, matched, and delivered to no one.                                          |
| Restarted                                           | Info     | The process start time changed. Expected after a deploy; unexplained, the container is being killed and respawned.                 |

The middle five are the reason this template is worth importing at all: each one answers HTTP 200
and looks perfectly healthy from outside while pushes are dead or quietly degraded.

`/healthz` is unauthenticated and reports **counts, never names** - how many origins may register
and how many EAS host groups are set, never which. Nothing secret is collected, so the item history
is safe to keep and safe to put on a shared dashboard.

> `{$ALLCLEAR.RELAY_URL}` must be the relay's **base** URL (`https://push.example.com`), as
> section 2 specifies - the template appends `/healthz` itself. A value ending in `/notify` is
> tolerated by the media type but will not work here.

### 6.3 Send the alerts somewhere that is not the relay

Collecting the items is not monitoring. A trigger that fires with no action behind it only colours
_Monitoring → Problems_; something has to carry it to a person. That needs a trigger action, the
same as section 5.2.

**Do not route these through `Allclear push`.** The "not answering" trigger fires precisely when
the relay cannot deliver a push, so paging through it is a smoke alarm wired to the thing that is
on fire. The relay's own alerts must leave by a different road - **email**, Teams, SMS, or whatever
second channel the team already reads. One deliberately boring email media type is enough; this
host produces almost no events.

Create a trigger action scoped to the relay host (by host group, or by the trigger tag
`scope=availability`) with an operation that sends to you over that other media.

**Then check the action you already have.** If `Allclear · notify on-call` matches on severity
alone, with no host group condition, it will now also catch this host's two High triggers and try
to page them through the relay. Either exclude the relay host from it, or put the host in a group
that action does not cover - which is why 6.1 says to choose the group deliberately.

Two smaller choices worth making on purpose:

- The **Restarted** trigger is Info and fires once on every deploy. Leave `INFO` out of the
  action's severity condition and it stays a dashboard breadcrumb instead of a page.
- **Critical Alerts enabled but no host group qualifies** is a configuration mistake, not an
  outage. It wants a daytime email, not a 3 a.m. one.

## 7. Troubleshooting

| Symptom                                                                                     | Cause and fix                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Test fails: `Allclear push failed: relay answered HTTP 401 {"error":"unauthorized",...}`    | `{$ALLCLEAR.SECRET}` differs from the relay's `ALLCLEAR_WEBHOOK_SECRET`. Re-paste both (watch for trailing whitespace or a rotated secret); restart the relay after changing its `.env`.                                                                                                                                                |
| Test fails: `relay_url is "{$ALLCLEAR.RELAY_URL}" - define the global macro...`             | The global macro is missing or misspelled. Create it as in section 2.                                                                                                                                                                                                                                                                   |
| Test fails: `relay answered HTTP 400 {"error":"invalid_severity"...}` (or `invalid_status`) | You left `{EVENT.NSEVERITY}` / `{EVENT.VALUE}` in the Test dialog. Enter `4` and `1`.                                                                                                                                                                                                                                                   |
| Test fails: `relay answered HTTP 429 {"error":"rate_limited"...}`                           | More than 60 webhooks a minute from this Zabbix server. Zabbix retries after `Attempt interval`; if it happens in normal operation, raise the relay's limit only after checking for a flapping trigger.                                                                                                                                 |
| Test fails with an SSL/certificate error                                                    | The Zabbix server does not trust the relay's certificate. Use a public CA (Let's Encrypt), or add your private CA to the Zabbix server host's trust store (`update-ca-certificates` / `update-ca-trust`) and restart `zabbix_server`. Do not put the relay on plain HTTP.                                                               |
| Test fails with a timeout or "cannot connect"                                               | Firewall or DNS between the **Zabbix server host** and the relay. Test with `curl https://push.example.com/healthz` on that host. Raise the media type `Timeout` (default here 15s) only if the relay is genuinely slow.                                                                                                                |
| Test succeeds with `{"sent":0,"failed":0}` and nothing arrives                              | The relay has no phone for that recipient on that server. Check: the user has signed in to the app since the relay was deployed; _Send to_ equals the username exactly; `{$ZABBIX.URL}` has the same origin as the URL entered in the app. The relay log line `recipient has no registered devices` confirms this case.                 |
| Test succeeds with `"sent":0` on the second try                                             | Expected: 60-second de-duplication. Change `eventid`.                                                                                                                                                                                                                                                                                   |
| `"failed":1` in the response                                                                | The relay accepted the alert but the push provider refused it. Look at the relay log (`notify: send failed` with the APNs/FCM reason) - see the relay README's troubleshooting table.                                                                                                                                                   |
| Test works, real problems do not page                                                       | Check the action: enabled, condition matches the trigger severity, the user is in `On-call`, the user has **Read** on the host, the media is enabled with a matching _Use if severity_ / _When active_. _Reports → Action log_ (6.x) or _Reports → Action log_ / the problem's _Actions_ column shows every attempt and its error text. |
| Step 2 fires although someone acknowledged                                                  | The acknowledgement happened after the step became due, or step 2 lacks the _Event is not acknowledged_ condition. Also check the frontend's _Acknowledge_ was ticked, not only a message added.                                                                                                                                        |
| Nobody is paged during maintenance                                                          | Intended: _Pause operations for suppressed problems_. Untick it if you want pages during maintenance.                                                                                                                                                                                                                                   |
| The app registers phones but shows `403 server_not_allowed` / `invalid_session`             | A relay-side setting (`ALLOWED_ZABBIX_SERVERS`, `ALLOW_HTTP_ZABBIX`) or an expired session; see the relay README.                                                                                                                                                                                                                       |
| The relay template was imported but no items appear                                         | Importing a template collects nothing on its own. Attach **Allclear push relay** to a host (section 6.1); until a host carries it, nothing polls.                                                                                                                                                                                       |
| Relay items collect, but a relay outage paged nobody                                        | The triggers have no action behind them. Section 6.3 - and send them by email or another channel, never through `Allclear push`, which is the thing that is down.                                                                                                                                                                       |
| Only the two `eas` items are unsupported                                                    | The deployed relay predates the `eas` block on `/healthz`. Check `curl https://push.example.com/healthz`; if there is no `eas` key, redeploy the relay. Everything else keeps collecting meanwhile.                                                                                                                                     |

Webhook log lines are written by `zabbix_server` at debug level 4 (`[ Allclear push ] POST ...`),
and failures at level 3, so `DebugLevel=4` (or a runtime `zabbix_server -R log_level_increase=alerter`)
shows exactly what was sent - minus the secret, which is never logged.

### A limit worth knowing about the Uptime Kuma triggers

The two Uptime Kuma triggers catch configuration drift - an environment variable lost in a redeploy -
while Zabbix is healthy, which is genuinely worth having. What they cannot catch is the case the
backstop exists for: if Zabbix is down, nothing here polls `/healthz` and nothing evaluates them.

Watching the backstop from the system it backs up has the same circular problem as 6.3. If you want
coverage that survives a Zabbix outage, point Uptime Kuma itself at the relay's `/healthz` with a
keyword check on `"enabled":true`, and route that alert through a channel that is not Allclear.
