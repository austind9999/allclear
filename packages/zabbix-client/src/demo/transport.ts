/**
 * An in-memory Zabbix API emulator used as a Transport.
 *
 * It answers exactly the JSON-RPC methods the client sends (apiinfo.version,
 * user.login, user.checkAuthentication, user.logout, hostgroup.get, host.get,
 * problem.get, trigger.get, event.get, item.get, history.get, trend.get,
 * user.get, event.acknowledge, maintenance.get, maintenance.create,
 * maintenance.update) with
 * Zabbix-shaped results built from ../../fixtures/*.json, and MUTATES its
 * state on writes so optimistic updates round-trip:
 *  - acknowledge → acknowledged '1' + an acknowledges[] entry with the demo
 *    user's name and clock; unacknowledge → '0'
 *  - suppress → suppression_data entry (maintenanceid '0') + suppressed '1';
 *    unsuppress removes manual suppressions
 *  - change severity → severity + old/new severity on the acknowledge
 *  - close → the problem disappears from problem.get and a recovery event
 *    appears in event.get (only when the trigger allows manual close)
 *  - maintenance.create → host.maintenance_status '1' + every open problem on
 *    that host suppressed by the maintenance; maintenance.update with
 *    active_till <= now ends it and clears both (and, like the real API,
 *    refuses an update that would leave the maintenance with no hosts)
 *
 * Version emulation (option `version`, default "7.0.9"):
 *  - >= 7.0 accepts `Authorization: Bearer`; < 7.0 ignores it (→ Not authorised)
 *  - >= 7.2 rejects body `auth`; < 7.2 accepts it
 *  - host.get: >= 6.4 rejects `selectGroups`; < 6.2 rejects `selectHostGroups`
 *  - event.get accepts both `selectAcknowledges` (>= 7.0) and the older
 *    `select_acknowledges` spelling
 *  - apiinfo.version / user.login / user.checkAuthentication must be called
 *    without auth, as on a real server
 *
 * Demo sign-in: any username with a non-empty password succeeds (the default
 * demo account is Ada Dawson, username "ada", Zabbix Admin); the username
 * "denied" authenticates but sees no host groups, hosts or problems.
 *
 * Items, 24 h history and 30-day trends are synthesised deterministically per
 * host from its template names (see ./synth.ts).
 */
import type {
  Transport,
  TransportResponse,
  ZbxAcknowledge,
  ZbxEvent,
  ZbxHost,
  ZbxHostGroup,
  ZbxLoginResult,
  ZbxMaintenance,
  ZbxProblem,
  ZbxRpcError,
  ZbxSuppressionData,
  ZbxTag,
  ZbxTrigger,
  ZbxUser,
} from '../types';
import { ZBX_ACK_ACTION } from '../types';
import { parseVersion } from '../client';
import {
  hostsFixture,
  inScenario,
  problemsFixture,
  usersFixture,
  type DemoScenario,
  type FixtureProblem,
  type FixtureSynth,
} from './fixtures';
import {
  specForItem,
  synthHistory,
  synthItems,
  synthTrends,
  type ElevatedItem,
  type SynthContext,
} from './synth';

export type { DemoScenario } from './fixtures';

export interface DemoOptions {
  scenario?: DemoScenario;
  /** simulated network latency in ms (default 120) */
  latencyMs?: number;
  /** unix seconds; defaults to Date.now()/1000 */
  now?: () => number;
  /** reported apiinfo.version (default "7.0.9") */
  version?: string;
}

export interface DemoTransport extends Transport {
  setScenario(scenario: DemoScenario): void;
  readonly scenario: DemoScenario;
  /** Fire a fresh Disaster problem (used by "Preview a notification" in demo mode). */
  injectProblem(): { eventid: string };
  /** Rebuild the data for the current scenario. Sessions survive. */
  reset(): void;
}

/** Username that authenticates but has no host access. */
export const DEMO_DENIED_USERNAME = 'denied';
export const DEMO_DEFAULT_VERSION = '7.0.9';
export const DEMO_DEFAULT_LATENCY_MS = 120;

// ───────────────────────────── internal state ─────────────────────────────

interface DemoUser extends ZbxUser {
  roleid: string;
  /** 1 user · 2 admin · 3 super admin (derived from roleid) */
  type: string;
}

interface DemoTrigger {
  description: string;
  manual_close: string;
  url: string;
}

interface DemoProblem {
  eventid: string;
  objectid: string;
  hostid: string;
  name: string;
  severity: string;
  clock: string;
  opdata: string;
  tags: ZbxTag[];
  acknowledged: string;
  acknowledges: ZbxAcknowledge[];
  suppression_data: ZbxSuppressionData[];
  trigger: DemoTrigger;
  /** item-level evidence, so Latest data agrees with the trigger */
  synth?: FixtureSynth;
  /** '0' while open */
  r_eventid: string;
  r_clock: string;
}

interface DemoMaintenance extends ZbxMaintenance {
  active_since: string;
  active_till: string;
  hostids: string[];
}

interface DemoSession {
  sessionid: string;
  userid: string;
}

interface State {
  hosts: ZbxHost[];
  users: DemoUser[];
  open: DemoProblem[];
  closed: DemoProblem[];
  maintenances: DemoMaintenance[];
  nextEventId: number;
  nextAckId: number;
  nextMaintenanceId: number;
  nextTriggerId: number;
}

class RpcFailure extends Error {
  readonly rpc: ZbxRpcError;
  constructor(rpc: ZbxRpcError) {
    super(`${rpc.message} ${rpc.data ?? ''}`.trim());
    this.rpc = rpc;
  }
}

const invalidParams = (data: string) =>
  new RpcFailure({ code: -32602, message: 'Invalid params.', data });
const notAuthorised = () => invalidParams('Not authorised.');
const applicationError = (data: string) =>
  new RpcFailure({ code: -32500, message: 'Application error.', data });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Zabbix accepts a scalar or an array for id filters. */
function idList(v: unknown): string[] | null {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map(String);
  return [String(v)];
}

function num(v: unknown, fallback: number): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
}

/** Apply a Zabbix `output` parameter: array of fields → pick (plus the id field), else everything. */
function project<T extends object>(row: T, output: unknown, idField: keyof T): Partial<T> {
  if (!Array.isArray(output)) return row;
  const picked: Partial<T> = {};
  picked[idField] = row[idField];
  for (const f of output) {
    const key = String(f) as keyof T;
    if (key in row) picked[key] = row[key];
  }
  return picked;
}

function projectMany<T extends object>(rows: T[], output: unknown, idField: keyof T): Partial<T>[] {
  return rows.map((r) => project(r, output, idField));
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function roleToType(roleid: string): string {
  return roleid === '2' || roleid === '3' ? roleid : '1';
}

function capitalise(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const SEVERITY_DOWN = '5';
const DOWN_PATTERN = /unreachable|off air|not answered|no answer/i;

// ───────────────────────────── the transport ─────────────────────────────

export function createDemoTransport(options: DemoOptions = {}): DemoTransport {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const latencyMs = options.latencyMs ?? DEMO_DEFAULT_LATENCY_MS;
  const version = options.version ?? DEMO_DEFAULT_VERSION;
  const [major, minor] = parseVersion(version);
  const atLeast = (maj: number, min: number) => major > maj || (major === maj && minor >= min);
  const acceptsBearer = atLeast(7, 0);
  const acceptsBodyAuth = !atLeast(7, 2);
  const acceptsSelectHostGroups = atLeast(6, 2);
  const acceptsSelectGroups = !atLeast(6, 4);

  let scenario: DemoScenario = options.scenario ?? 'degraded';
  const sessions = new Map<string, DemoSession>();
  const adhocUsers: DemoUser[] = [];
  let sessionCounter = 0;
  let state: State = build(scenario);

  // ── seeding ──────────────────────────────────────────────────────────────

  function fixtureUsers(): DemoUser[] {
    return usersFixture.users.map((u) => ({
      ...u,
      roleid: u.roleid ?? '1',
      type: roleToType(u.roleid ?? '1'),
    }));
  }

  function allUsers(): DemoUser[] {
    return [...state.users, ...adhocUsers];
  }

  function userById(userid: string): DemoUser | undefined {
    return allUsers().find((u) => u.userid === userid);
  }

  function ackUserFields(
    userid: string,
    users: DemoUser[],
  ): Pick<ZbxAcknowledge, 'username' | 'name' | 'surname'> {
    const u = users.find((x) => x.userid === userid);
    return { username: u?.username ?? '', name: u?.name ?? '', surname: u?.surname ?? '' };
  }

  function seedProblem(
    p: FixtureProblem,
    hosts: ZbxHost[],
    users: DemoUser[],
    t: number,
    ackCounter: { n: number },
  ): DemoProblem | null {
    const host = hosts.find((h) => h.host === p.host);
    if (!host) return null;
    const acknowledges: ZbxAcknowledge[] = p.acknowledges.map((a) => ({
      acknowledgeid: String(ackCounter.n++),
      userid: a.userid,
      eventid: p.eventid,
      clock: String(t - a.clockOffset),
      message: a.message,
      action: a.action,
      old_severity: a.old_severity ?? '0',
      new_severity: a.new_severity ?? '0',
      suppress_until:
        a.suppressUntilOffset !== undefined
          ? String(a.suppressUntilOffset === 0 ? 0 : t + a.suppressUntilOffset)
          : '0',
      ...ackUserFields(a.userid, users),
    }));
    const suppression_data: ZbxSuppressionData[] = p.suppression_data.map((s) => ({
      maintenanceid: s.maintenanceid,
      suppress_until: String(s.untilOffset === 0 ? 0 : t + s.untilOffset),
      ...(s.userid !== undefined ? { userid: s.userid } : {}),
    }));
    return {
      eventid: p.eventid,
      objectid: p.objectid,
      hostid: host.hostid,
      name: p.name,
      severity: p.severity,
      clock: String(t - p.clockOffset),
      opdata: p.opdata,
      tags: clone(p.tags),
      acknowledged: p.acknowledged,
      acknowledges,
      suppression_data,
      trigger: { ...p.trigger },
      ...(p.synth ? { synth: { ...p.synth } } : {}),
      r_eventid: '0',
      r_clock: '0',
    };
  }

  function build(s: DemoScenario): State {
    const t = now();
    const hosts = clone(hostsFixture.hosts);
    const users = fixtureUsers();
    const ackCounter = { n: 1 };

    const open: DemoProblem[] = [];
    for (const p of problemsFixture.problems) {
      if (!inScenario(p.scenarios, s)) continue;
      const seeded = seedProblem(p, hosts, users, t, ackCounter);
      if (seeded) open.push(seeded);
    }

    const closed: DemoProblem[] = [];
    for (const r of problemsFixture.resolved) {
      if (!inScenario(r.scenarios, s)) continue;
      const host = hosts.find((h) => h.host === r.host);
      if (!host) continue;
      closed.push({
        eventid: r.eventid,
        objectid: r.objectid,
        hostid: host.hostid,
        name: r.name,
        severity: r.severity,
        clock: String(t - r.clockOffset),
        opdata: '',
        tags: [],
        acknowledged: '0',
        acknowledges: [],
        suppression_data: [],
        trigger: { description: r.name, manual_close: '0', url: '' },
        r_eventid: r.r_eventid,
        r_clock: String(t - r.recoveryOffset),
      });
    }

    const maintenances: DemoMaintenance[] = [];
    for (const m of problemsFixture.maintenances) {
      if (!inScenario(m.scenarios, s)) continue;
      const host = hosts.find((h) => h.host === m.host);
      if (!host) continue;
      const since = String(t - m.sinceOffset);
      const till = String(t + m.tillOffset);
      maintenances.push({
        maintenanceid: m.maintenanceid,
        name: m.name,
        active_since: since,
        active_till: till,
        maintenance_type: '0',
        description: '',
        hostids: [host.hostid],
        hosts: [{ hostid: host.hostid }],
        timeperiods: [
          { timeperiod_type: '0', start_date: since, period: String(m.tillOffset + m.sinceOffset) },
        ],
      });
      host.maintenance_status = '1';
      host.maintenanceid = m.maintenanceid;
      host.maintenance_from = since;
    }

    const maxMaint = maintenances.reduce((mx, m) => Math.max(mx, Number(m.maintenanceid) || 0), 0);
    return {
      hosts,
      users,
      open,
      closed,
      maintenances,
      nextEventId: 200001,
      nextAckId: ackCounter.n,
      nextMaintenanceId: Math.max(100, maxMaint + 1),
      nextTriggerId: 590001,
    };
  }

  // ── helpers over state ────────────────────────────────────────────────────

  function hostById(hostid: string): ZbxHost | undefined {
    return state.hosts.find((h) => h.hostid === hostid);
  }

  function hostRef(hostid: string): Pick<ZbxHost, 'hostid' | 'host' | 'name'> {
    const h = hostById(hostid);
    return h
      ? { hostid: h.hostid, host: h.host, name: h.name }
      : { hostid, host: hostid, name: hostid };
  }

  /** Drop expired manual suppressions, as Zabbix's housekeeper would. */
  function pruneSuppressions(): void {
    const t = now();
    for (const p of state.open) {
      p.suppression_data = p.suppression_data.filter((s) => {
        const until = Number(s.suppress_until);
        return until === 0 || until > t;
      });
    }
  }

  function toZbxProblem(p: DemoProblem, params: Record<string, unknown>): ZbxProblem {
    const row: ZbxProblem = {
      eventid: p.eventid,
      source: '0',
      object: '0',
      objectid: p.objectid,
      clock: p.clock,
      ns: '0',
      r_eventid: p.r_eventid,
      r_clock: p.r_clock,
      r_ns: '0',
      correlationid: '0',
      userid: '0',
      name: p.name,
      acknowledged: p.acknowledged,
      severity: p.severity,
      opdata: p.opdata,
      suppressed: p.suppression_data.length > 0 ? '1' : '0',
      cause_eventid: '0',
      urls: [],
    };
    if (params.selectTags !== undefined) row.tags = clone(p.tags);
    if (params.selectAcknowledges !== undefined) row.acknowledges = clone(p.acknowledges);
    if (params.selectSuppressionData !== undefined)
      row.suppression_data = clone(p.suppression_data);
    return row;
  }

  function triggerRows(): ZbxTrigger[] {
    const seen = new Map<string, ZbxTrigger>();
    for (const p of [...state.open, ...state.closed]) {
      if (seen.has(p.objectid)) continue;
      seen.set(p.objectid, {
        triggerid: p.objectid,
        description: p.trigger.description,
        priority: p.severity,
        manual_close: p.trigger.manual_close,
        // The demo has no disabled triggers; answer the field the real server
        // answers so a client that filters on it behaves the same here.
        status: '0',
        url: p.trigger.url,
        hosts: [hostRef(p.hostid)],
      });
    }
    return [...seen.values()];
  }

  function eventRows(): ZbxEvent[] {
    const rows: ZbxEvent[] = [];
    const problemEvent = (p: DemoProblem): ZbxEvent => ({
      eventid: p.eventid,
      source: '0',
      object: '0',
      objectid: p.objectid,
      clock: p.clock,
      ns: '0',
      value: '1',
      acknowledged: p.acknowledged,
      severity: p.severity,
      name: p.name,
      r_eventid: p.r_eventid,
      opdata: p.opdata,
      suppressed: p.suppression_data.length > 0 ? '1' : '0',
      hosts: [hostRef(p.hostid)],
      acknowledges: clone(p.acknowledges),
      tags: clone(p.tags),
    });
    for (const p of state.open) rows.push(problemEvent(p));
    for (const p of state.closed) {
      rows.push(problemEvent(p));
      rows.push({
        eventid: p.r_eventid,
        source: '0',
        object: '0',
        objectid: p.objectid,
        clock: p.r_clock,
        ns: '0',
        value: '0',
        acknowledged: '0',
        severity: '0',
        name: p.name,
        r_eventid: '0',
        opdata: '',
        suppressed: '0',
        hosts: [hostRef(p.hostid)],
        acknowledges: [],
        tags: clone(p.tags),
      });
    }
    return rows;
  }

  function downSince(hostid: string): number | null {
    let since: number | null = null;
    for (const p of state.open) {
      if (p.hostid !== hostid || p.severity !== SEVERITY_DOWN || !DOWN_PATTERN.test(p.name))
        continue;
      const c = Number(p.clock);
      if (since === null || c < since) since = c;
    }
    return since;
  }

  /** Item targets for this host, taken from its own open problems. */
  function elevated(hostid: string): ElevatedItem[] {
    const out: ElevatedItem[] = [];
    for (const p of state.open) {
      if (p.hostid !== hostid || !p.synth) continue;
      out.push({
        key: p.synth.key,
        value: p.synth.value,
        since: Number(p.clock),
        ramp: p.synth.rampSeconds,
      });
    }
    return out;
  }

  function synthCtx(hostid: string): SynthContext {
    return { now: now(), downSince: downSince(hostid), elevated: elevated(hostid) };
  }

  function loginResult(u: DemoUser, sessionid: string): ZbxLoginResult {
    return {
      sessionid,
      userid: u.userid,
      username: u.username,
      name: u.name,
      surname: u.surname,
      roleid: u.roleid,
      type: u.type,
      url: '',
      autologin: '0',
      autologout: '15m',
      lang: 'default',
      theme: 'default',
      timezone: 'default',
      debug_mode: '0',
      gui_access: '0',
      userdirectoryid: '0',
    };
  }

  // ── auth ──────────────────────────────────────────────────────────────────

  function authTokenOf(
    body: Record<string, unknown>,
    headers: Record<string, string>,
  ): string | null {
    const headerName = Object.keys(headers).find((k) => k.toLowerCase() === 'authorization');
    const headerValue = headerName ? headers[headerName] : undefined;
    const bearer = headerValue && /^Bearer\s+(.+)$/i.exec(headerValue)?.[1];
    if ('auth' in body && body.auth !== null && body.auth !== undefined) {
      if (!acceptsBodyAuth)
        throw invalidParams('Invalid parameter "/": unexpected parameter "auth".');
      return String(body.auth);
    }
    if (bearer && acceptsBearer) return bearer.trim();
    return null;
  }

  function hasAnyAuth(body: Record<string, unknown>, headers: Record<string, string>): boolean {
    if ('auth' in body && body.auth !== null && body.auth !== undefined) return true;
    return Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
  }

  function requireSession(token: string | null): DemoUser {
    const s = token ? sessions.get(token) : undefined;
    const u = s ? userById(s.userid) : undefined;
    if (!u) throw notAuthorised();
    return u;
  }

  const isDenied = (u: DemoUser) => u.username.toLowerCase() === DEMO_DENIED_USERNAME;

  // ── methods ───────────────────────────────────────────────────────────────

  const NO_AUTH_METHODS = new Set(['apiinfo.version', 'user.login', 'user.checkAuthentication']);

  function handle(method: string, params: Record<string, unknown>, user: DemoUser | null): unknown {
    switch (method) {
      case 'apiinfo.version':
        return version;

      case 'user.login': {
        const username = str(params.username)?.trim() ?? '';
        const password = str(params.password) ?? '';
        if (!username || !password) {
          throw invalidParams('Incorrect user name or password or account is temporarily blocked.');
        }
        let u = allUsers().find((x) => x.username.toLowerCase() === username.toLowerCase());
        if (!u) {
          u = {
            userid: String(100 + adhocUsers.length + 1),
            username,
            name: capitalise(username),
            surname: '',
            roleid: '1',
            type: '1',
          };
          adhocUsers.push(u);
        }
        const sessionid = `demo-session-${++sessionCounter}-${u.userid}`;
        sessions.set(sessionid, { sessionid, userid: u.userid });
        return params.userData ? loginResult(u, sessionid) : sessionid;
      }

      case 'user.checkAuthentication': {
        const sessionid = str(params.sessionid) ?? '';
        const s = sessions.get(sessionid);
        const u = s ? userById(s.userid) : undefined;
        if (!u) throw invalidParams('Session terminated, re-login, please.');
        return loginResult(u, sessionid);
      }
    }

    // Everything below needs a session.
    if (!user) throw notAuthorised();
    const denied = isDenied(user);

    switch (method) {
      case 'user.logout': {
        for (const [k, s] of sessions) if (s.userid === user.userid) sessions.delete(k);
        return true;
      }

      case 'hostgroup.get': {
        if (denied) return [];
        const groups = new Map<string, ZbxHostGroup>();
        for (const h of state.hosts) {
          if (params.with_hosts && h.status !== '0') continue;
          for (const g of h.hostgroups ?? [])
            if (!groups.has(g.groupid)) groups.set(g.groupid, { ...g });
        }
        const rows = [...groups.values()].sort((a, b) => Number(a.groupid) - Number(b.groupid));
        return projectMany(rows, params.output, 'groupid');
      }

      case 'host.get': {
        if (denied) return [];
        if (params.selectGroups !== undefined && !acceptsSelectGroups) {
          throw invalidParams('Invalid parameter "/": unexpected parameter "selectGroups".');
        }
        if (params.selectHostGroups !== undefined && !acceptsSelectHostGroups) {
          throw invalidParams('Invalid parameter "/": unexpected parameter "selectHostGroups".');
        }
        const hostids = idList(params.hostids);
        const filter = isRecord(params.filter) ? params.filter : {};
        const statusFilter = idList(filter.status);
        return state.hosts
          .filter((h) => !hostids || hostids.includes(h.hostid))
          .filter((h) => !statusFilter || statusFilter.includes(h.status))
          .map((h) => {
            const { hostgroups, parentTemplates, interfaces, ...base } = h;
            const row: Record<string, unknown> = project(base, params.output, 'hostid');
            if (params.selectHostGroups !== undefined) {
              row.hostgroups = projectMany(hostgroups ?? [], params.selectHostGroups, 'groupid');
            }
            if (params.selectGroups !== undefined) {
              row.groups = projectMany(hostgroups ?? [], params.selectGroups, 'groupid');
            }
            if (params.selectParentTemplates !== undefined) {
              row.parentTemplates = projectMany(
                parentTemplates ?? [],
                params.selectParentTemplates,
                'templateid',
              );
            }
            if (params.selectInterfaces !== undefined) {
              row.interfaces = projectMany(
                interfaces ?? [],
                params.selectInterfaces,
                'interfaceid',
              );
            }
            return row;
          });
      }

      case 'problem.get': {
        if (denied) return [];
        pruneSuppressions();
        const eventids = idList(params.eventids);
        const hostids = idList(params.hostids);
        const source = [...state.open, ...(params.recent === true ? state.closed : [])];
        const rows = source
          .filter((p) => !eventids || eventids.includes(p.eventid))
          .filter((p) => !hostids || hostids.includes(p.hostid))
          .map((p) => toZbxProblem(p, params));
        const desc = str(params.sortorder)?.toUpperCase() === 'DESC';
        rows.sort((a, b) => (desc ? -1 : 1) * (Number(a.eventid) - Number(b.eventid)));
        return rows.map((r) =>
          Array.isArray(params.output) ? project(r, params.output, 'eventid') : r,
        );
      }

      case 'trigger.get': {
        if (denied) return [];
        const triggerids = idList(params.triggerids);
        return triggerRows()
          .filter((t) => !triggerids || triggerids.includes(t.triggerid))
          .map((t) => {
            const { hosts, ...base } = t;
            const row: Record<string, unknown> = project(base, params.output, 'triggerid');
            if (params.selectHosts !== undefined)
              row.hosts = projectMany(hosts ?? [], params.selectHosts, 'hostid');
            return row;
          });
      }

      case 'event.get': {
        if (denied) return [];
        const from = num(params.time_from, 0);
        const till = num(params.time_till, Number.POSITIVE_INFINITY);
        const eventids = idList(params.eventids);
        const objectids = idList(params.objectids);
        const value = idList(params.value);
        let rows = eventRows().filter((e) => {
          const c = Number(e.clock);
          return c >= from && c <= till;
        });
        if (eventids) rows = rows.filter((e) => eventids.includes(e.eventid));
        if (objectids) rows = rows.filter((e) => objectids.includes(e.objectid));
        if (value) rows = rows.filter((e) => value.includes(e.value));
        const desc = str(params.sortorder)?.toUpperCase() === 'DESC';
        rows.sort((a, b) => {
          const d = Number(a.clock) - Number(b.clock) || Number(a.eventid) - Number(b.eventid);
          return desc ? -d : d;
        });
        const limit = num(params.limit, 0);
        if (limit > 0) rows = rows.slice(0, limit);
        return rows.map((e) => {
          const { hosts, acknowledges, tags, ...base } = e;
          const row: Record<string, unknown> = project(base, params.output, 'eventid');
          if (params.selectHosts !== undefined)
            row.hosts = projectMany(hosts ?? [], params.selectHosts, 'hostid');
          // 7.0 renamed select_acknowledges → selectAcknowledges; accept both.
          if (params.select_acknowledges !== undefined || params.selectAcknowledges !== undefined) {
            row.acknowledges = acknowledges;
          }
          if (params.selectTags !== undefined) row.tags = tags;
          return row;
        });
      }

      case 'item.get': {
        if (denied) return [];
        const hostids = idList(params.hostids);
        const itemids = idList(params.itemids);
        const hosts = state.hosts
          .filter((h) => !hostids || hostids.includes(h.hostid))
          .filter((h) => params.monitored !== true || h.status === '0');
        let items = hosts.flatMap((h) => synthItems(h, synthCtx(h.hostid)));
        if (itemids) items = items.filter((i) => itemids.includes(i.itemid));
        const sortfield =
          str(params.sortfield) ??
          (Array.isArray(params.sortfield) ? str(params.sortfield[0]) : undefined);
        if (sortfield === 'name') {
          const desc = str(params.sortorder)?.toUpperCase() === 'DESC';
          items.sort((a, b) => (desc ? -1 : 1) * a.name.localeCompare(b.name));
        }
        return items.map((i) => {
          const { tags, ...base } = i;
          const row: Record<string, unknown> = project(base, params.output, 'itemid');
          if (params.selectTags !== undefined) row.tags = tags;
          return row;
        });
      }

      case 'history.get':
      case 'trend.get': {
        if (denied) return [];
        const itemids = idList(params.itemids) ?? [];
        const t = now();
        const from = num(params.time_from, t - 86_400);
        const till = Math.min(num(params.time_till, t), t);
        const desc = str(params.sortorder)?.toUpperCase() === 'DESC';
        const limit = num(params.limit, 0);
        const out: unknown[] = [];
        for (const itemid of itemids) {
          const host = state.hosts.find((h) => specForItem(h, itemid) !== undefined);
          if (!host) continue;
          const spec = specForItem(host, itemid);
          if (!spec) continue;
          const ctx = synthCtx(host.hostid);
          const rows =
            method === 'history.get'
              ? synthHistory(spec, itemid, from, till, ctx)
              : synthTrends(spec, itemid, from, till, ctx);
          out.push(...rows);
        }
        out.sort((a, b) => {
          const ca = Number((a as { clock: string }).clock);
          const cb = Number((b as { clock: string }).clock);
          return desc ? cb - ca : ca - cb;
        });
        const limited = limit > 0 ? out.slice(0, limit) : out;
        return Array.isArray(params.output)
          ? limited.map((r) => project(r as Record<string, unknown>, params.output, 'itemid'))
          : limited;
      }

      case 'user.get': {
        const rows: ZbxUser[] = allUsers().map((u) => ({
          userid: u.userid,
          username: u.username,
          name: u.name,
          surname: u.surname,
          roleid: u.roleid,
        }));
        return projectMany(rows, params.output, 'userid');
      }

      case 'maintenance.get': {
        if (denied) return [];
        const maintenanceids = idList(params.maintenanceids);
        // Zabbix returns the maintenance record only; hosts and time periods
        // need selectHosts / selectTimeperiods, which the app never asks for.
        const rows: ZbxMaintenance[] = state.maintenances
          .filter((m) => !maintenanceids || maintenanceids.includes(m.maintenanceid))
          .map((m) => ({
            maintenanceid: m.maintenanceid,
            name: m.name,
            active_since: m.active_since,
            active_till: m.active_till,
            maintenance_type: m.maintenance_type,
            description: m.description,
          }));
        return projectMany(rows, params.output, 'maintenanceid');
      }

      case 'event.acknowledge':
        return acknowledge(params, user);

      case 'maintenance.create':
        return maintenanceCreate(params);

      case 'maintenance.update':
        return maintenanceUpdate(params);

      default:
        throw new RpcFailure({
          code: -32601,
          message: 'Method not found.',
          data: `Method "${method}" is not supported by the demo server.`,
        });
    }
  }

  // ── writes ────────────────────────────────────────────────────────────────

  function acknowledge(params: Record<string, unknown>, user: DemoUser): unknown {
    const eventids = idList(params.eventids);
    if (!eventids || eventids.length === 0)
      throw invalidParams('Invalid parameter "/eventids": cannot be empty.');
    const action = num(params.action, Number.NaN);
    if (!Number.isInteger(action) || action <= 0)
      throw invalidParams('Invalid parameter "/action": an integer is expected.');
    const message = str(params.message) ?? '';
    const wantsMessage = (action & ZBX_ACK_ACTION.MESSAGE) !== 0;
    if (wantsMessage && message.trim() === '')
      throw invalidParams('Invalid parameter "/message": cannot be empty.');
    const wantsSeverity = (action & ZBX_ACK_ACTION.CHANGE_SEVERITY) !== 0;
    const severity = num(params.severity, Number.NaN);
    if (wantsSeverity && !(Number.isInteger(severity) && severity >= 0 && severity <= 5)) {
      throw invalidParams('Invalid parameter "/severity": value must be one of 0, 1, 2, 3, 4, 5.');
    }
    const wantsSuppress = (action & ZBX_ACK_ACTION.SUPPRESS) !== 0;
    const until = num(params.suppress_until, Number.NaN);
    if (wantsSuppress && !(Number.isInteger(until) && until >= 0)) {
      throw invalidParams('Invalid parameter "/suppress_until": an integer is expected.');
    }

    const targets = eventids.map((id) => {
      const p =
        state.open.find((x) => x.eventid === id) ?? state.closed.find((x) => x.eventid === id);
      if (!p)
        throw invalidParams(
          `No permissions to referred object or it does not exist! (event ${id})`,
        );
      return p;
    });
    // Validate before mutating anything, as Zabbix does.
    if (action & ZBX_ACK_ACTION.CLOSE) {
      for (const p of targets) {
        if (p.trigger.manual_close !== '1') {
          throw applicationError('Cannot close problem: trigger does not allow manual closing.');
        }
      }
    }

    const t = now();
    for (const p of targets) {
      const oldSeverity = p.severity;
      if (action & ZBX_ACK_ACTION.ACKNOWLEDGE) p.acknowledged = '1';
      if (action & ZBX_ACK_ACTION.UNACKNOWLEDGE) p.acknowledged = '0';
      if (wantsSeverity) p.severity = String(severity);
      if (wantsSuppress) {
        p.suppression_data.push({
          maintenanceid: '0',
          suppress_until: String(until),
          userid: user.userid,
        });
      }
      if (action & ZBX_ACK_ACTION.UNSUPPRESS) {
        p.suppression_data = p.suppression_data.filter((s) => s.maintenanceid !== '0');
      }
      p.acknowledges.push({
        acknowledgeid: String(state.nextAckId++),
        userid: user.userid,
        eventid: p.eventid,
        clock: String(t),
        message,
        action: String(action),
        old_severity: wantsSeverity ? oldSeverity : '0',
        new_severity: wantsSeverity ? String(severity) : '0',
        suppress_until: wantsSuppress ? String(until) : '0',
        username: user.username,
        name: user.name,
        surname: user.surname,
      });
      if (action & ZBX_ACK_ACTION.CLOSE && p.r_eventid === '0') {
        p.r_eventid = String(state.nextEventId++);
        p.r_clock = String(t);
        state.open = state.open.filter((x) => x !== p);
        state.closed.push(p);
      }
    }
    return { eventids: targets.map((p) => p.eventid) };
  }

  function maintenanceCreate(params: Record<string, unknown>): unknown {
    const name = str(params.name) ?? '';
    if (!name) throw invalidParams('Invalid parameter "/1/name": cannot be empty.');
    if (name.length > 128) throw invalidParams('Invalid parameter "/1/name": value is too long.');
    const t = now();
    const since = num(params.active_since, t);
    const till = num(params.active_till, Number.NaN);
    if (!Number.isFinite(till) || till <= since) {
      throw invalidParams(
        'Invalid parameter "/1/active_till": value must be greater than active_since.',
      );
    }
    const hosts = Array.isArray(params.hosts) ? params.hosts : [];
    const hostids = hosts
      .map((h) => (isRecord(h) ? str(h.hostid) : undefined))
      .filter((x): x is string => !!x);
    if (hostids.length === 0)
      throw invalidParams(
        'Invalid parameter "/1": at least one host or host group must be specified.',
      );
    for (const id of hostids) {
      if (!hostById(id))
        throw invalidParams(`No permissions to referred object or it does not exist! (host ${id})`);
    }
    const maintenanceid = String(state.nextMaintenanceId++);
    const m: DemoMaintenance = {
      maintenanceid,
      name,
      active_since: String(since),
      active_till: String(till),
      maintenance_type: String(num(params.maintenance_type, 0)),
      description: str(params.description) ?? '',
      hostids,
      hosts: hostids.map((hostid) => ({ hostid })),
      timeperiods: Array.isArray(params.timeperiods)
        ? (params.timeperiods as DemoMaintenance['timeperiods'])
        : [{ timeperiod_type: 0, start_date: since, period: till - since }],
    };
    state.maintenances.push(m);
    if (since <= t) applyMaintenance(m);
    return { maintenanceids: [maintenanceid] };
  }

  function applyMaintenance(m: DemoMaintenance): void {
    for (const hostid of m.hostids) {
      const h = hostById(hostid);
      if (!h) continue;
      h.maintenance_status = '1';
      h.maintenanceid = m.maintenanceid;
      h.maintenance_from = m.active_since;
      for (const p of state.open) {
        if (p.hostid !== hostid) continue;
        if (p.suppression_data.some((s) => s.maintenanceid === m.maintenanceid)) continue;
        p.suppression_data.push({ maintenanceid: m.maintenanceid, suppress_until: m.active_till });
      }
    }
  }

  function endMaintenance(m: DemoMaintenance): void {
    for (const hostid of m.hostids) {
      const h = hostById(hostid);
      if (h && h.maintenanceid === m.maintenanceid) {
        h.maintenance_status = '0';
        h.maintenanceid = '0';
        h.maintenance_from = '0';
      }
    }
    for (const p of state.open) {
      p.suppression_data = p.suppression_data.filter((s) => s.maintenanceid !== m.maintenanceid);
    }
  }

  function maintenanceUpdate(params: Record<string, unknown>): unknown {
    const maintenanceid = str(params.maintenanceid);
    const m = state.maintenances.find((x) => x.maintenanceid === maintenanceid);
    if (!m) throw invalidParams('No permissions to referred object or it does not exist!');
    // maintenance.update replaces the host/group list; Zabbix refuses to leave it empty.
    if (params.hosts !== undefined || params.groups !== undefined) {
      const hosts = Array.isArray(params.hosts) ? params.hosts : [];
      const groups = Array.isArray(params.groups) ? params.groups : [];
      const hostids = hosts
        .map((h) => (isRecord(h) ? str(h.hostid) : undefined))
        .filter((x): x is string => !!x);
      if (hostids.length === 0 && groups.length === 0) {
        throw invalidParams(
          'Invalid parameter "/1": at least one host or host group must be specified.',
        );
      }
      for (const id of hostids) {
        if (!hostById(id))
          throw invalidParams(
            `No permissions to referred object or it does not exist! (host ${id})`,
          );
      }
      if (hostids.length > 0) {
        m.hostids = hostids;
        m.hosts = hostids.map((hostid) => ({ hostid }));
      }
    }
    if (params.active_till !== undefined) {
      const till = num(params.active_till, Number.NaN);
      if (!Number.isFinite(till))
        throw invalidParams('Invalid parameter "/1/active_till": an integer is expected.');
      m.active_till = String(till);
      for (const p of state.open) {
        for (const s of p.suppression_data)
          if (s.maintenanceid === m.maintenanceid) s.suppress_until = String(till);
      }
      if (till <= now()) endMaintenance(m);
    }
    if (params.name !== undefined) m.name = str(params.name) ?? m.name;
    return { maintenanceids: [m.maintenanceid] };
  }

  // ── transport surface ─────────────────────────────────────────────────────

  async function post(
    _url: string,
    body: unknown,
    headers: Record<string, string>,
  ): Promise<TransportResponse> {
    if (latencyMs > 0) await sleep(latencyMs);
    const req = isRecord(body) ? body : {};
    const id = typeof req.id === 'number' ? req.id : 0;
    const respond = (result: unknown): TransportResponse => ({
      status: 200,
      json: { jsonrpc: '2.0', result, id },
    });
    const fail = (error: ZbxRpcError): TransportResponse => ({
      status: 200,
      json: { jsonrpc: '2.0', error, id },
    });

    try {
      if (!isRecord(body) || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
        throw new RpcFailure({
          code: -32600,
          message: 'Invalid Request.',
          data: 'Expected a JSON-RPC 2.0 request object.',
        });
      }
      const method = req.method;
      const params = isRecord(req.params) ? req.params : {};
      let user: DemoUser | null = null;
      if (NO_AUTH_METHODS.has(method)) {
        if (hasAnyAuth(req, headers)) {
          throw invalidParams(
            `The "${method}" method must be called without authorization header or "auth" parameter.`,
          );
        }
      } else {
        user = requireSession(authTokenOf(req, headers));
      }
      return respond(handle(method, params, user));
    } catch (e) {
      if (e instanceof RpcFailure) return fail(e.rpc);
      throw e;
    }
  }

  function injectProblem(): { eventid: string } {
    const host = state.hosts.find((h) => h.host === 'automation-01') ?? state.hosts[0];
    if (!host) throw new Error('demo fixture has no hosts');
    const t = now();
    const eventid = String(state.nextEventId++);
    state.open.push({
      eventid,
      objectid: String(state.nextTriggerId++),
      hostid: host.hostid,
      name: `${host.name} is unreachable`,
      severity: SEVERITY_DOWN,
      clock: String(t),
      opdata: 'ICMP loss 100 %',
      tags: [{ tag: 'scope', value: 'availability' }],
      acknowledged: '0',
      acknowledges: [],
      suppression_data: [],
      trigger: {
        description: `${host.name} has not answered ICMP for 3 minutes`,
        manual_close: '1',
        url: '',
      },
      r_eventid: '0',
      r_clock: '0',
    });
    return { eventid };
  }

  return {
    post,
    get scenario() {
      return scenario;
    },
    setScenario(next: DemoScenario) {
      scenario = next;
      state = build(next);
    },
    reset() {
      state = build(scenario);
    },
    injectProblem,
  };
}
