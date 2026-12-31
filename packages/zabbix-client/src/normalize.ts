/**
 * Wire (Zbx*) → domain normalisers. Pure functions, unit tested.
 *
 * The Zabbix API returns every scalar as a string. These helpers turn them
 * into numbers/booleans, tolerate the 6.0 vs 7.x differences (host groups,
 * acknowledge user expansion) and never throw on odd input - a missing or
 * malformed field degrades to a sensible default instead.
 */
import type {
  Acknowledge,
  Host,
  HostInterface,
  InterfaceKind,
  Item,
  Maintenance,
  Problem,
  Session,
  Severity,
  Suppression,
  TimelineEvent,
  TrendPoint,
  User,
  ZbxAcknowledge,
  ZbxEvent,
  ZbxHost,
  ZbxInterface,
  ZbxItem,
  ZbxLoginResult,
  ZbxMaintenance,
  ZbxProblem,
  ZbxSuppressionData,
  ZbxTrend,
  ZbxTrigger,
  ZbxUser,
} from './types';
import { ZBX_ACK_ACTION } from './types';

/** Parse a Zabbix numeric string; `fallback` when missing or not a number. */
export function toNumber(value: string | number | undefined | null, fallback = 0): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Clamp any string/number to 0–5. Anything unparseable is 0 (Not classified). */
export function toSeverity(value: string | number | undefined | null): Severity {
  const n = Math.trunc(toNumber(value, 0));
  if (n <= 0) return 0;
  if (n >= 5) return 5;
  return n as Severity;
}

/** Zabbix flags are '0' | '1' strings. */
export function toFlag(value: string | number | boolean | undefined | null): boolean {
  if (typeof value === 'boolean') return value;
  return toNumber(value, 0) === 1;
}

/** "Name Surname", or the username, or the userid when nothing else is known. */
export function displayNameOf(u: {
  name?: string | null;
  surname?: string | null;
  username?: string | null;
  userid: string;
}): string {
  const full = [u.name, u.surname]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(' ');
  if (full) return full;
  if (u.username && u.username.trim()) return u.username.trim();
  return u.userid;
}

const INTERFACE_KINDS: Record<string, InterfaceKind> = {
  '1': 'agent',
  '2': 'snmp',
  '3': 'ipmi',
  '4': 'jmx',
};

export function normalizeInterface(i: ZbxInterface): HostInterface {
  return {
    ip: i.ip ?? '',
    dns: i.dns ?? '',
    kind: INTERFACE_KINDS[String(i.type)] ?? 'agent',
    main: toFlag(i.main),
  };
}

/** Handles both 6.0 `groups` and 7.x `hostgroups`; `enabled` = status '0'. */
export function normalizeHost(h: ZbxHost): Host {
  const groups = (h.hostgroups ?? h.groups ?? []).map((g) => ({
    groupid: g.groupid,
    name: g.name,
  }));
  const inMaintenance = toFlag(h.maintenance_status);
  const maintenanceid = h.maintenanceid && h.maintenanceid !== '0' ? h.maintenanceid : null;
  const maintenanceFrom = toNumber(h.maintenance_from, 0);
  return {
    hostid: h.hostid,
    host: h.host,
    name: h.name && h.name.trim() ? h.name : h.host,
    enabled: toNumber(h.status, 0) === 0,
    inMaintenance,
    maintenanceid,
    maintenanceFrom: inMaintenance && maintenanceFrom > 0 ? maintenanceFrom : null,
    groups,
    templates: (h.parentTemplates ?? []).map((t) => t.name),
    interfaces: (h.interfaces ?? []).map(normalizeInterface),
  };
}

export function normalizeAcknowledge(a: ZbxAcknowledge): Acknowledge {
  const action = toNumber(a.action, 0);
  const changesSeverity = (action & ZBX_ACK_ACTION.CHANGE_SEVERITY) !== 0;
  const suppresses = (action & ZBX_ACK_ACTION.SUPPRESS) !== 0;
  return {
    id: a.acknowledgeid,
    userid: a.userid,
    username: a.username ?? null,
    displayName: displayNameOf(a),
    clock: toNumber(a.clock, 0),
    message: a.message ?? '',
    action,
    oldSeverity: changesSeverity ? toSeverity(a.old_severity) : null,
    newSeverity: changesSeverity ? toSeverity(a.new_severity) : null,
    suppressUntil: suppresses ? toNumber(a.suppress_until, 0) : null,
  };
}

/** `suppress_until` '0' means "indefinitely" → `until: null`; maintenanceid '0' → null. */
export function normalizeSuppression(s: ZbxSuppressionData): Suppression {
  const until = toNumber(s.suppress_until, 0);
  return {
    maintenanceid: s.maintenanceid && s.maintenanceid !== '0' ? s.maintenanceid : null,
    until: until > 0 ? until : null,
  };
}

/**
 * Joins the trigger (hosts, manual_close, description, url) onto the problem.
 * `trigger` may be undefined when trigger.get did not return it (deleted trigger):
 * the problem is still listed, with no hosts and manualClose false.
 *
 * `suppressed` is true when Zabbix says so ('suppressed' flag) OR when there is
 * any suppression_data - 6.0 servers do not always keep the flag in sync.
 */
export function normalizeProblem(p: ZbxProblem, trigger: ZbxTrigger | undefined): Problem {
  const suppressions = (p.suppression_data ?? []).map(normalizeSuppression);
  const acknowledges = (p.acknowledges ?? []).map(normalizeAcknowledge);
  return {
    eventid: p.eventid,
    triggerid: p.objectid,
    name: p.name ?? '',
    severity: toSeverity(p.severity),
    clock: toNumber(p.clock, 0),
    acknowledged: toFlag(p.acknowledged),
    suppressed: toFlag(p.suppressed) || suppressions.length > 0,
    suppressions,
    opdata: p.opdata ?? '',
    tags: (p.tags ?? []).map((t) => ({ tag: t.tag, value: t.value ?? '' })),
    acknowledges,
    hosts: (trigger?.hosts ?? []).map((h) => ({ hostid: h.hostid, host: h.host, name: h.name })),
    manualClose: trigger?.manual_close === '1',
    triggerDescription: trigger?.description ?? p.name ?? '',
    triggerUrl: trigger?.url ? trigger.url : null,
  };
}

/**
 * Event kind from `value`: '1' problem, '0' recovery.
 *
 * `problemEventid` is null here: a recovery event does not carry the id of the
 * problem it resolves (only the problem event carries `r_eventid` pointing
 * forward). The client fills it in when both events are present in the same
 * event.get response - see `linkRecoveryEvents`.
 */
export function normalizeEvent(e: ZbxEvent): TimelineEvent {
  return {
    eventid: e.eventid,
    clock: toNumber(e.clock, 0),
    kind: e.value === '1' ? 'problem' : 'recovery',
    severity: toSeverity(e.severity),
    name: e.name ?? '',
    hosts: (e.hosts ?? []).map((h) => ({ hostid: h.hostid, host: h.host, name: h.name })),
    acknowledges: (e.acknowledges ?? []).map(normalizeAcknowledge),
    problemEventid: null,
    // `object` 0 is a trigger, and only then does `objectid` hold a triggerid.
    // Zabbix reuses objectid for items, LLD rules and services, so reading it
    // without checking would hand a link builder an id of the wrong kind.
    triggerid: e.object === '0' && e.objectid !== '' && e.objectid !== '0' ? e.objectid : null,
  };
}

/**
 * Fill `problemEventid` on recovery events whose problem event is in the same
 * batch (problem.r_eventid === recovery.eventid). Returns a new array.
 */
export function linkRecoveryEvents(raw: ZbxEvent[], normalised: TimelineEvent[]): TimelineEvent[] {
  const problemByRecovery = new Map<string, string>();
  for (const e of raw) {
    if (e.value === '1' && e.r_eventid && e.r_eventid !== '0') {
      problemByRecovery.set(e.r_eventid, e.eventid);
    }
  }
  return normalised.map((ev) =>
    ev.kind === 'recovery' && problemByRecovery.has(ev.eventid)
      ? { ...ev, problemEventid: problemByRecovery.get(ev.eventid) ?? null }
      : ev,
  );
}

export function normalizeItem(i: ZbxItem): Item {
  const vt = Math.trunc(toNumber(i.value_type, 0));
  return {
    itemid: i.itemid,
    hostid: i.hostid ?? null,
    name: i.name ?? '',
    key: i.key_ ?? '',
    lastValue: i.lastvalue ?? '',
    lastClock: toNumber(i.lastclock, 0),
    units: i.units ?? '',
    valueType: (vt >= 0 && vt <= 4 ? vt : 0) as Item['valueType'],
    tags: (i.tags ?? []).map((t) => ({ tag: t.tag, value: t.value ?? '' })),
  };
}

export function normalizeTrend(t: ZbxTrend): TrendPoint {
  return {
    clock: toNumber(t.clock, 0),
    num: toNumber(t.num, 0),
    min: toNumber(t.value_min, 0),
    avg: toNumber(t.value_avg, 0),
    max: toNumber(t.value_max, 0),
  };
}

export function normalizeUser(u: ZbxUser): User {
  return {
    userid: u.userid,
    username: u.username ?? '',
    name: u.name ?? '',
    surname: u.surname ?? '',
    displayName: displayNameOf(u),
  };
}

export function normalizeMaintenance(m: ZbxMaintenance): Maintenance {
  return {
    maintenanceid: m.maintenanceid,
    name: m.name ?? '',
    activeSince: toNumber(m.active_since, 0),
    activeTill: toNumber(m.active_till, 0),
  };
}

function toUserType(value: string | undefined): Session['type'] {
  const n = toNumber(value, 1);
  return n === 2 || n === 3 ? n : 1;
}

export function normalizeSession(
  login: ZbxLoginResult,
  server: string,
  apiVersion: string,
): Session {
  return {
    server,
    sessionid: login.sessionid,
    userid: login.userid,
    username: login.username ?? '',
    name: login.name ?? '',
    surname: login.surname ?? '',
    displayName: displayNameOf(login),
    roleid: login.roleid ? login.roleid : null,
    type: toUserType(login.type),
    apiVersion,
  };
}
