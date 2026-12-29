# Proposal: Uptime Kuma alerts, configured in the app

Status: **phase 2 built** on branch `uptime-kuma-alerts`, 2026-12-29. Phases 1 and 3 remain
unscheduled. Written after establishing that Uptime Kuma runs here as a remote watchdog for when
Zabbix itself is down.

> **What was actually built, and why it is smaller than this document.** The goal settled as "use
> Allclear to get the critical items in Uptime Kuma only." Needing _only_ the critical subset
> removes the reason to read Uptime Kuma at all: it can push a webhook per monitor, so the relay
> never has to discover the state of monitors nobody asked about. That deletes the `/metrics`
> polling, the stored API key, the scheduler, and with them most of section "What option B costs"
> below. What remains is `POST /notify/uptime-kuma`, an exact-match allowlist in the relay's
> environment, and no credential at rest anywhere. The analysis below is kept because it is why the
> simpler design is the right one, and because phase 3 would reintroduce every cost it lists.

## Why this exists

The whole alert chain today begins at Zabbix: a trigger fires, Zabbix posts the webhook, the relay
turns it into a push. Every link after Zabbix is sound, and the relay is watched by
`zabbix/allclear-relay-template.yaml` - from Zabbix. So the one failure the chain cannot report is
Zabbix being down, and that is the failure Uptime Kuma exists to catch.

The ask is to enable this per user, from Settings, with the user supplying an Uptime Kuma URL and
API key.

## What "supply an API key" actually implies

Uptime Kuma has no supported read API. Its internal Socket.IO interface is explicitly not supported
for third-party use and may change between releases; the status-page JSON would mean publishing
internal broadcast infrastructure. What is left, and what an API key is actually for, is the
Prometheus endpoint at `/metrics`: HTTP Basic auth, username ignored, the API key as the password,
returning `monitor_status{monitor_name="..."}` per monitor.

That is a _pull_ interface, which forces the first real decision.

**A. The app polls `/metrics` itself.** Cheap, no new relay state, no credential leaves the phone.
It also does not work: the app polls only while it is open, so this buys a screen, not an alert.
It fails the actual requirement and should be rejected.

**B. The relay polls on the user's behalf and pushes.** This delivers alerts. It is also a real
change to what the relay is, and the cost should be stated plainly rather than discovered later.

## What option B costs

**1. The relay stops being accountless.** `server.ts` opens with the claim that registrations are
verified against the user's own Zabbix server "so the relay has no accounts of its own." That is
not a throwaway comment - it is why the relay holds nothing worth stealing beyond device tokens.
Under B it holds a long-lived third-party credential per user and runs a scheduler. That is a new
category of responsibility, and it makes us custodians of a key to someone's monitoring system.

**2. The app's secret inventory doubles, and the new one is worse.** `secureStorage.ts` states that
the Zabbix session id is "the only secret the app keeps" and the password is never stored anywhere.
A session id expires. An Uptime Kuma API key does not, and it cannot be scoped - it reads every
monitor on the instance. Per Uptime Kuma's own wiki, creating the first API key
**permanently disables basic auth on `/metrics`**. That is an irreversible change to the instance -
but it has already happened here: a key exists, created for another app, so this cost is already
paid on our own instance. It still applies to anyone adopting this from a clean install, so the UI
should say it before the field rather than after.

**3. The credential has to travel and rest.** It goes over the wire to the relay and sits there.
That means encryption at rest, a revocation path on sign-out, and a decision about what happens to
it when a device is removed.

## The Critical boundary - a hard line

`eas.ts` records why Apple granted the Critical Alerts entitlement after refusing twice: the gate is
enforceable because "membership lives in Zabbix, the list of groups that count lives in the relay's
environment, and neither can be widened from inside the app."

Anything configured in Settings is, by definition, widenable from inside the app.

**Therefore: Uptime Kuma alerts configured in-app must be capped at Time Sensitive.** A user may
choose any severity including Disaster, and Disaster still pierces Focus modes - but `easCritical`
stays false for this path, unconditionally, so nothing configured in the app can ring through a
silenced phone. This is not a tuning knob. It is the condition on which the entitlement was granted.

If EAS transmitter coverage during a Zabbix outage is wanted - and there is a decent argument for
it, since Uptime Kuma would be the only remaining path to a Critical alert - that must be a separate
mechanism: an operator-set allowlist of monitor names in the relay's environment, mirroring
`EAS_HOST_GROUPS` exactly, fail-closed and exact-match. Two mechanisms, deliberately not connected.
Do not let the app setting reach it.

## Proposed design

**Settings.** A section "Uptime Kuma (backup alerts)", off by default, containing: the instance URL,
the API key, a Test connection button that reports how many monitors were found, and - once
connected - the monitor list with a per-monitor toggle and severity picker. Per-monitor severity is
what gives different monitors different alert levels; recall that on iOS this resolves to just two
outcomes for this path, Time Sensitive for a new Disaster and active for everything else.

**Identity.** The app registers the configuration with the relay the same way it registers a device:
carrying the Zabbix session id, verified with `user.checkAuthentication`. No new account system, and
the existing trust model is preserved unchanged. Alerts are then delivered to the devices already
registered under that same Zabbix identity.

**Relay.** Store encrypted. A scheduler polls each registered instance, diffs `monitor_status`
against the previous reading, and emits transitions. Synthetic dedupe keys, since there is no
`eventid`. Backoff when an instance is unreachable, so a dead Uptime Kuma does not become an alert
storm of its own.

## Open questions, including one that matters

**Setup requires Zabbix to be up.** Identity is verified against Zabbix, so the backstop can only be
configured while the thing it backs up is healthy. That is acceptable, but it must be true in the
user's head: you cannot enable this during the outage it exists to cover.

**Nothing watches Uptime Kuma.** Zabbix can watch it, but that fails in the case we care about. This
is irreducible; accept it and say so.

**Scale.** Polling is per user per instance. For one organisation this is nothing. It is worth
knowing it does not generalise before anyone suggests it should.

**App-side.** A notification with no Zabbix event cannot deep-link to `ProblemDetailScreen`. Needs a
defined tap target.

## Recommendation: three phases, and phase 1 may be enough

**Phase 1 - no code at all.** Point Uptime Kuma at the relay's `/healthz` and at the Zabbix frontend,
and give it its own notification channel - email, Pushover, anything not routed through our own
stack. This closes the real hole today and is independent of Allclear entirely. It is worth doing
before deciding whether the rest is needed, because it may answer the need on its own.

**Phase 2 - relay only, operator-configured.** Polling and push driven by relay environment config
for our own instance. Proves the pipeline end to end with no credential handling and no app change.

**Phase 3 - the in-app setting as specced above.** Only if phases 1 and 2 leave a real gap.

The honest summary: phase 3 is perhaps three to five days of work to this codebase's standard, and
it buys per-user configuration of something that, for a single organisation with one Uptime Kuma
instance, phase 2 already delivers.

## Addendum, 2026-12-29: identifying EAS monitors in phase 1

Asked directly, so recorded here. **Phase 1 cannot produce an Allclear Critical Alert.** The
entitlement is granted per app and belongs to Allclear; nothing routed outside Allclear can use it.
In phase 1 the loudness has to come from whatever app receives the notification - Pushover's iOS
client holds its own Critical Alerts entitlement, opt-in in its settings, with a separate toggle for
emergency priority.

What phase 1 _can_ do is distinguish EAS monitors, and the convention chosen now matters later.
Uptime Kuma has no severity concept: routing is severity. Each monitor selects which notification
providers apply, so one deliberately loud provider ticked only on the EAS transmitter monitors is
the whole mechanism.

Pick that convention with phase 2 in mind. The relay allowlist would match **monitor name, exactly**

- mirroring `isEasCritical`, where exact-match-not-substring exists so that "Transmitters -
  decommissioned" cannot qualify because "Transmitters" is configured. Two consequences: a strict,
  stable name prefix is worth adopting now, and renaming a monitor in Uptime Kuma later would silently
  drop it out of Critical. That fails closed, which is right, but it will surprise someone.

Matching on tags would be more stable than names, but tag delivery in the notification payload
varies by version and was not confirmed. Name matching is the safer thing to rely on today.
