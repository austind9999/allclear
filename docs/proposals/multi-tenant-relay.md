# Proposal: per-server secrets for the push relay

Status: **draft, not scheduled.** Written 2026-12-02 while thinking about whether the relay could
serve Zabbix servers other than our own.

## Why this exists

Today the relay serves one organisation. Opening it to others is tempting because the hosting is
free, but free hosting is not the constraint that matters. Two things are:

1. **Only we can relay for the App Store app.** APNs addresses pushes to `APNS_BUNDLE_ID`
   (`com.austind9999.allclear`) signed with `APNS_KEY_ID` / `APNS_TEAM_ID`. Someone self-hosting
   the relay would need our `.p8`. So "run your own relay" is only an answer for a fork shipped
   under its own bundle id - which the MIT licence invites, and which is the cheapest route for
   anyone who wants independence. Everyone else has to go through our relay or have no push.
2. **A shared secret is a shared blast radius.** The current model is safe for one tenant and
   unsafe for several, for the reasons below.

Cost is not a factor here. Operational commitment is: people would page their on-call through this
service, so our downtime becomes their missed outage, and we would hold other organisations' device
tokens and Zabbix usernames - which makes us a data controller for them, not just a host.

## Where the current model breaks

Three concrete problems, all in today's code:

**1. One secret for everyone.** `config.webhookSecret` is a single string. `requireSecret` compares
the presented `x-allclear-secret` against it. Hand that to five organisations and any one of them
can post to `/notify` as any other.

**2. `/notify` can address every tenant at once.** `server` is optional in `notifySchema`, and
`store.findByRecipient(username, server)` treats a missing server as _match this username on every
origin_:

```ts
const wantServer = server ? new URL(server).origin : null;
return this.all().filter((d) => {
  if (d.username !== username) return false;
  if (wantServer === null) return true; // <- cross-tenant delivery
  return new URL(d.zabbixServer).origin === wantServer;
});
```

With one tenant that is a convenience. With many it means org A pages org B's `admin` by leaving
one field out. This is the single most important thing to fix.

**3. Tenant-shaped settings are global.** `easHostGroups` - the host groups whose Disaster problems
may ring through a silenced phone - is one list in the relay's environment. Each organisation has
its own idea of which groups are critical. Same for `allowedZabbixServers`, which becomes a
registry rather than a flag.

Registration is already in reasonable shape: `POST /devices` verifies the session against the
Zabbix server the caller names, so a device can only be registered for a server the caller actually
holds a session on. That is the right foundation and does not need rethinking.

## Proposed model

Introduce a **tenant**: one Zabbix server (origin), its credential, and its settings.

```ts
export interface Tenant {
  /** Stable id, used in logs and metrics. Not a secret. */
  id: string;
  /** Normalised origins this tenant may register devices for. Usually one. */
  origins: string[];
  /** sha256 hex of this tenant's webhook secret. The secret itself is never stored. */
  secretHash: string;
  /** Host groups whose Disaster problems may use the critical sound, per tenant. */
  easHostGroups: string[];
  quotas: {
    maxDevices: number;
    notifyPerMinute: number;
    testPushesPerHour: number;
  };
  /** Operational contact, for when their registrations start failing. */
  contact: string;
  enabled: boolean;
  createdAt: string;
}
```

### Resolving the tenant on `/notify`

Look the tenant up **by hash of the presented secret**, not by comparing against each tenant in
turn. One sha256 and a map lookup: constant work regardless of tenant count, and no timing signal
that distinguishes "wrong secret" from "secret belonging to someone else".

```ts
const presented = headerValue(request.headers['x-allclear-secret']);
const tenant = presented ? tenants.bySecretHash(sha256(presented)) : null;
if (!tenant?.enabled) return reply.code(401).send({ error: 'unauthorized', ... });
```

Then the rule that closes hole 2:

> **The tenant's origins decide the scope. The request body cannot widen it.**

- `server` omitted -> scope to the tenant's origins, never to all devices.
- `server` present but not one of the tenant's origins -> `403 server_not_allowed`. Do not silently
  narrow; a Zabbix configured with the wrong URL should be told.
- `findByRecipient` loses its `null`-means-everything branch. The wildcard should not be reachable.

### `POST /devices`

`allowedZabbixServers` becomes "the union of every enabled tenant's origins", computed from the
registry. Behaviour is otherwise unchanged, including the demo-origin bypass, which must keep
working - it is what lets App Review and curious users see the app at all.

Enforce `quotas.maxDevices` per tenant here, so one organisation cannot fill the store.

### `POST /devices/:token/test`

Unchanged in shape: possession of the device token is still the proof. But charge the test against
the owning tenant's `testPushesPerHour` as well as the existing per-token and per-source limits, so
the relay cannot be used as a free notification endpoint at a tenant's expense.

## Where tenants live

A JSON file alongside `STORE_PATH`, read at boot and on `SIGHUP`, is enough for the invite-list
scale this is aimed at - a handful of organisations added by hand. It keeps the deployment story
identical to today's.

It is **not** enough if this ever becomes self-serve: that needs a real datastore, an admin API, and
a signup flow with email verification. Explicitly out of scope here. If we get there, the tenant
interface above is the seam to swap.

Note that `/data/devices.json` itself is also a single JSON file with a write chain. It is fine for
one tenant and will not stay fine; worth replacing before, not after, it becomes someone else's
problem.

## Migration

The relay must not break on the deploy that introduces this.

1. Keep reading `ALLCLEAR_WEBHOOK_SECRET`. If set and no tenant file exists, synthesise a single
   tenant from the existing environment: origins from `ALLOWED_ZABBIX_SERVERS` (or, if unset, a
   wildcard tenant that preserves today's behaviour), `easHostGroups` from `EAS_HOST_GROUPS`,
   generous quotas. Behaviour is then byte-identical to today.
2. Log a warning when the synthesised tenant is wildcard, naming it as the thing to fix.
3. Once a tenant file exists, `ALLCLEAR_WEBHOOK_SECRET` is ignored and said so at boot.

This means step 1 ships with no coordination, and our own Zabbix keeps working untouched.

## Observability

- Every `/notify` and `/devices` log line gains `tenant` (the id, never the secret).
- `/healthz` reports tenant count and whether a wildcard tenant is active - today there is no way to
  tell a locked-down relay from an open one without probing it from outside, which is how we found
  out `ALLOWED_ZABBIX_SERVERS` was unset at all.
- A quota rejection should be loud. Silent throttling of someone's outage alerts is the worst
  failure this service can have.

## Open questions

- **Secret rotation.** Overlapping secrets per tenant (accept two hashes during a window) or a hard
  cutover? Overlap is kinder and barely more code.
- **Who issues secrets?** A CLI subcommand that prints the secret once and stores only the hash is
  the smallest thing that works.
- **Do we want this at all?** The honest alternative is to tell other organisations to fork, build
  under their own bundle id, and run their own relay. That costs us nothing and commits us to
  nothing. This proposal is only worth building if we actually want to operate a service.
