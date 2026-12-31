/**
 * Test factories for the model. Neutral sample data only (stations KXYZ and
 * KQRS, hosts like kxyz-tx-01, people like Ada Dawson) - nothing here comes
 * from a real deployment.
 *
 * All clocks derive from a fixed *local* date so the tests are independent of
 * the machine's time zone.
 */
import type {
  Acknowledge,
  Host,
  HostGroup,
  HostInterface,
  Maintenance,
  Problem,
  ProblemHostRef,
  TimelineEvent,
  User,
} from '@allclear/zabbix-client';
import { ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import { DEFAULT_KINDS } from './kinds';
import type { Board, DeriveInput } from './types';

/** Unix seconds at a local wall-clock time on the reference day (offset in days). */
export function at(hour: number, minute = 0, dayOffset = 0): number {
  return Math.floor(new Date(2026, 8, 5 + dayOffset, hour, minute, 0, 0).getTime() / 1000);
}

/** "Now" for every test: 09:41 local on the reference day. */
export const NOW = at(9, 41);

let seq = 0;
const next = (prefix: string): string => `${prefix}${++seq}`;

export function mkGroup(name: string): HostGroup {
  return { groupid: `g-${name.toLowerCase().replace(/\s+/g, '-')}`, name };
}

export interface HostSpec {
  hostid?: string;
  /** technical name; defaults to `name` */
  host?: string;
  /** visible name */
  name?: string;
  groups?: string[];
  templates?: string[];
  interfaces?: HostInterface[];
  inMaintenance?: boolean;
  enabled?: boolean;
}

export function mkHost(spec: HostSpec = {}): Host {
  const hostid = spec.hostid ?? next('h');
  const name = spec.name ?? spec.host ?? `host-${hostid}`;
  return {
    hostid,
    host: spec.host ?? name,
    name,
    enabled: spec.enabled ?? true,
    inMaintenance: spec.inMaintenance ?? false,
    maintenanceid: spec.inMaintenance ? 'm1' : null,
    maintenanceFrom: spec.inMaintenance ? NOW - 3600 : null,
    groups: (spec.groups ?? []).map(mkGroup),
    templates: spec.templates ?? [],
    interfaces: spec.interfaces ?? [{ ip: '10.0.0.1', dns: '', kind: 'snmp', main: true }],
  };
}

/**
 * A maintenance window as maintenance.get returns it, keyed by the same
 * maintenanceid mkHost stamps on a host in maintenance ('m1').
 */
export function mkMaintenance(spec: Partial<Maintenance> = {}): Maintenance {
  const activeSince = spec.activeSince ?? NOW - 3600;
  return {
    maintenanceid: spec.maintenanceid ?? 'm1',
    name: spec.name ?? 'Allclear · kxyz-tx-01 · Ada Dawson',
    activeSince,
    activeTill: spec.activeTill ?? activeSince + 4 * 3600,
  };
}

/** Index windows the way the store keeps them: by maintenanceid. */
export function windowsOf(...maintenances: Maintenance[]): Record<string, Maintenance> {
  const out: Record<string, Maintenance> = {};
  for (const m of maintenances) out[m.maintenanceid] = m;
  return out;
}

export function mkAck(spec: Partial<Acknowledge> = {}): Acknowledge {
  return {
    id: spec.id ?? next('a'),
    userid: spec.userid ?? '10',
    username: spec.username ?? 'ada',
    displayName: spec.displayName ?? 'Ada Dawson',
    clock: spec.clock ?? NOW - 600,
    message: spec.message ?? '',
    action: spec.action ?? ZBX_ACK_ACTION.ACKNOWLEDGE,
    oldSeverity: spec.oldSeverity ?? null,
    newSeverity: spec.newSeverity ?? null,
    suppressUntil: spec.suppressUntil ?? null,
  };
}

export function mkUser(spec: Partial<User> = {}): User {
  const name = spec.name ?? 'Ada';
  const surname = spec.surname ?? 'Dawson';
  return {
    userid: spec.userid ?? next('u'),
    username: spec.username ?? 'ada',
    name,
    surname,
    displayName: spec.displayName ?? `${name} ${surname}`.trim(),
  };
}

const toRef = (h: Host | ProblemHostRef): ProblemHostRef => ({
  hostid: h.hostid,
  host: h.host,
  name: h.name,
});

export interface ProblemSpec extends Partial<Omit<Problem, 'hosts'>> {
  hosts?: (Host | ProblemHostRef)[];
}

export function mkProblem(spec: ProblemSpec = {}): Problem {
  return {
    eventid: spec.eventid ?? next('e'),
    triggerid: spec.triggerid ?? next('t'),
    name: spec.name ?? 'Unavailable by ICMP ping',
    severity: spec.severity ?? 4,
    clock: spec.clock ?? NOW - 720,
    acknowledged: spec.acknowledged ?? false,
    suppressed: spec.suppressed ?? false,
    suppressions: spec.suppressions ?? [],
    opdata: spec.opdata ?? '',
    tags: spec.tags ?? [],
    acknowledges: spec.acknowledges ?? [],
    hosts: (spec.hosts ?? []).map(toRef),
    manualClose: spec.manualClose ?? false,
    triggerDescription: spec.triggerDescription ?? '',
    triggerUrl: spec.triggerUrl ?? null,
  };
}

export interface EventSpec extends Partial<Omit<TimelineEvent, 'hosts'>> {
  hosts?: (Host | ProblemHostRef)[];
}

export function mkEvent(spec: EventSpec = {}): TimelineEvent {
  return {
    eventid: spec.eventid ?? next('ev'),
    clock: spec.clock ?? NOW - 3600,
    kind: spec.kind ?? 'problem',
    severity: spec.severity ?? 4,
    name: spec.name ?? 'Unavailable by ICMP ping',
    hosts: (spec.hosts ?? []).map(toRef),
    acknowledges: spec.acknowledges ?? [],
    problemEventid: spec.problemEventid ?? null,
    // A trigger event by default, which is what nearly every fixture means;
    // pass null explicitly for the internal/service events that have no trigger.
    triggerid: spec.triggerid === undefined ? '2001' : spec.triggerid,
  };
}

export function mkBoard(spec: Partial<Board> & { id: string }): Board {
  const board: Board = {
    id: spec.id,
    name: spec.name ?? spec.id,
    groups: spec.groups ?? [],
    kinds: spec.kinds ?? [],
    air: spec.air ?? false,
  };
  if (spec.pattern !== undefined) board.pattern = spec.pattern;
  return board;
}

/** Fill in the DeriveInput defaults: shipped kinds, no events, NOW. */
export function input(over: Partial<DeriveInput> = {}): DeriveInput {
  return {
    hosts: over.hosts ?? [],
    problems: over.problems ?? [],
    events: over.events ?? [],
    boards: over.boards ?? [],
    kinds: over.kinds ?? DEFAULT_KINDS,
    now: over.now ?? NOW,
    ...(over.hostGroups ? { hostGroups: over.hostGroups } : {}),
    ...(over.users ? { users: over.users } : {}),
    ...(over.maintenances ? { maintenances: over.maintenances } : {}),
  };
}

/** Unwrap a possibly-undefined value in a test, failing loudly. */
export function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${what} to be present`);
  return value;
}
