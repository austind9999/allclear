/**
 * Optimistic patches for every write. Each helper returns a NEW array with the
 * one problem/host changed the way Zabbix will change it once the write lands,
 * so the row moves immediately and the next poll simply confirms it. The store
 * keeps a snapshot and restores it when the API call fails.
 */
import { ASSIGN_PREFIX, ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import type { Acknowledge, Host, Problem, Session, Severity, User } from '@allclear/zabbix-client';
import { LOCAL_MAINTENANCE_ID } from '@/model/types';

/** Who performed the write - filled in from the session for synthetic acknowledgements. */
export interface Actor {
  userid: string;
  username: string;
  displayName: string;
}

export const actorFromSession = (s: Session | null): Actor =>
  s
    ? { userid: s.userid, username: s.username, displayName: s.displayName }
    : { userid: '0', username: 'you', displayName: 'You' };

/** maintenanceid placeholder until maintenance.create returns the real one. */
export { LOCAL_MAINTENANCE_ID } from '@/model/types';

let localSeq = 0;
/** ids of synthetic acknowledgements never collide with Zabbix ids (all digits). */
export const localAckId = (): string => `local-${++localSeq}`;

export function syntheticAck(
  actor: Actor,
  now: number,
  action: number,
  extra: Partial<
    Pick<Acknowledge, 'message' | 'oldSeverity' | 'newSeverity' | 'suppressUntil'>
  > = {},
): Acknowledge {
  return {
    id: localAckId(),
    userid: actor.userid,
    username: actor.username,
    displayName: actor.displayName,
    clock: now,
    message: extra.message ?? '',
    action,
    oldSeverity: extra.oldSeverity ?? null,
    newSeverity: extra.newSeverity ?? null,
    suppressUntil: extra.suppressUntil ?? null,
  };
}

function patchProblem(
  problems: Problem[],
  eventid: string,
  fn: (p: Problem) => Problem,
): Problem[] {
  let changed = false;
  const next = problems.map((p) => {
    if (p.eventid !== eventid) return p;
    changed = true;
    return fn(p);
  });
  return changed ? next : problems;
}

function patchHost(hosts: Host[], hostid: string, fn: (h: Host) => Host): Host[] {
  let changed = false;
  const next = hosts.map((h) => {
    if (h.hostid !== hostid) return h;
    changed = true;
    return fn(h);
  });
  return changed ? next : hosts;
}

export function ackPatch(
  problems: Problem[],
  eventid: string,
  actor: Actor,
  now: number,
): Problem[] {
  return patchProblem(problems, eventid, (p) => ({
    ...p,
    acknowledged: true,
    acknowledges: [...p.acknowledges, syntheticAck(actor, now, ZBX_ACK_ACTION.ACKNOWLEDGE)],
  }));
}

export function unackPatch(
  problems: Problem[],
  eventid: string,
  actor: Actor,
  now: number,
): Problem[] {
  return patchProblem(problems, eventid, (p) => ({
    ...p,
    acknowledged: false,
    acknowledges: [...p.acknowledges, syntheticAck(actor, now, ZBX_ACK_ACTION.UNACKNOWLEDGE)],
  }));
}

export function messagePatch(
  problems: Problem[],
  eventid: string,
  message: string,
  actor: Actor,
  now: number,
): Problem[] {
  return patchProblem(problems, eventid, (p) => ({
    ...p,
    acknowledges: [
      ...p.acknowledges,
      syntheticAck(actor, now, ZBX_ACK_ACTION.MESSAGE, { message }),
    ],
  }));
}

export const assignMessage = (user: Pick<User, 'username' | 'displayName'>): string =>
  `${ASSIGN_PREFIX}${user.username} — ${user.displayName}`;

export function assignPatch(
  problems: Problem[],
  eventid: string,
  user: Pick<User, 'username' | 'displayName'>,
  actor: Actor,
  now: number,
): Problem[] {
  return messagePatch(problems, eventid, assignMessage(user), actor, now);
}

export function severityPatch(
  problems: Problem[],
  eventid: string,
  severity: Severity,
  actor: Actor,
  now: number,
): Problem[] {
  return patchProblem(problems, eventid, (p) => ({
    ...p,
    severity,
    acknowledges: [
      ...p.acknowledges,
      syntheticAck(actor, now, ZBX_ACK_ACTION.CHANGE_SEVERITY, {
        oldSeverity: p.severity,
        newSeverity: severity,
      }),
    ],
  }));
}

/** until: unix seconds, or null for indefinitely (Zabbix suppress_until 0). */
export function suppressPatch(
  problems: Problem[],
  eventid: string,
  until: number | null,
  actor: Actor,
  now: number,
): Problem[] {
  return patchProblem(problems, eventid, (p) => ({
    ...p,
    suppressed: true,
    suppressions: [{ maintenanceid: null, until }],
    acknowledges: [
      ...p.acknowledges,
      syntheticAck(actor, now, ZBX_ACK_ACTION.SUPPRESS, { suppressUntil: until ?? 0 }),
    ],
  }));
}

export function unsuppressPatch(
  problems: Problem[],
  eventid: string,
  actor: Actor,
  now: number,
): Problem[] {
  return patchProblem(problems, eventid, (p) => ({
    ...p,
    suppressed: false,
    suppressions: [],
    acknowledges: [...p.acknowledges, syntheticAck(actor, now, ZBX_ACK_ACTION.UNSUPPRESS)],
  }));
}

export function closePatch(problems: Problem[], eventid: string): Problem[] {
  const next = problems.filter((p) => p.eventid !== eventid);
  return next.length === problems.length ? problems : next;
}

export function maintenancePatch(
  hosts: Host[],
  hostid: string,
  since: number,
  maintenanceid: string = LOCAL_MAINTENANCE_ID,
): Host[] {
  return patchHost(hosts, hostid, (h) => ({
    ...h,
    inMaintenance: true,
    maintenanceid,
    maintenanceFrom: since,
  }));
}

export function endMaintenancePatch(hosts: Host[], hostid: string): Host[] {
  return patchHost(hosts, hostid, (h) => ({
    ...h,
    inMaintenance: false,
    maintenanceid: null,
    maintenanceFrom: null,
  }));
}

/** Toast copy for the writes, in one place so tests and screens agree. */
export const WRITE_TOAST = {
  acknowledged: 'Acknowledged · written to Zabbix',
  unacknowledged: 'Acknowledgement removed',
  suppressed: (label: string): string => `Suppressed · ${label} · written to Zabbix`,
  unsuppressed: 'Suppression removed · written to Zabbix',
  severity: (label: string): string => `Severity changed to ${label} · written to Zabbix`,
  message: 'Message saved · written to Zabbix',
  assigned: (name: string): string => `Assigned to ${name}`,
  closed: 'Problem closed · written to Zabbix',
  maintenanceCreated: (label: string): string => `Maintenance created · ${label}`,
  maintenanceEnded: 'Maintenance ended · written to Zabbix',
  failed: "Couldn't write to Zabbix",
} as const;
