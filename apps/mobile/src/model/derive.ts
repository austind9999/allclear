/**
 * derive() - the roll-up.
 *
 * Hosts + problems + today's events + the user's boards and kind rules go in;
 * everything the screens read comes out (host and board status, the headline,
 * severity counts, the timeline). Pure and O(hosts + problems): every join is
 * a Map lookup. Recomputed on every poll, never stored.
 *
 * The one rule that matters everywhere: a problem counts toward status,
 * headline and counts only when it is not suppressed and its host is not in
 * maintenance. Such problems still appear in lists (under "acked").
 */
import type {
  Acknowledge,
  Assignee,
  Host,
  HostInterface,
  InterfaceKind,
  Maintenance,
  Problem,
  ProblemHostRef,
  Severity,
  Suppression,
  TimelineEvent,
  User,
} from '@allclear/zabbix-client';
import { ASSIGN_PREFIX, ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import type { BoardAssignment } from './boards';
import { assignHost, prepareBoards } from './boards';
import { clockHM, durationLabel, firstName, relAge, shortName, startOfToday } from './format';
import { compileKinds, kindOf, kindOrder } from './kinds';
import { SEV_KEY_SHORT, severityKey, severityLabel, statusWord } from './severity';
import type {
  Board,
  BoardView,
  Derived,
  DeriveInput,
  Headline,
  HostView,
  KindSection,
  ProblemStateKind,
  ProblemView,
  SevCount,
  TimelineEntry,
  TimelineTone,
  UnknownBucket,
  UnknownSystem,
} from './types';
import {
  LOCAL_MAINTENANCE_ID,
  SEVERITY_KEYS,
  UNASSIGNED_BOARD_ID,
  UNASSIGNED_BOARD_NAME,
  UNKNOWN_BOARD_NAME,
  UNKNOWN_SYSTEM_NAME,
} from './types';

// ───────────────────────────── counting rule ─────────────────────────────

/**
 * A problem counts toward board status, headline and severity counts only when
 * it is not suppressed and its host is not in maintenance.
 */
export function isCounted(problem: Problem, host: Host | undefined): boolean {
  return !problem.suppressed && !(host?.inMaintenance ?? false);
}

// ───────────────────────────── small helpers ─────────────────────────────

const IFACE_LABEL: Record<InterfaceKind, string> = {
  agent: 'Zabbix agent',
  snmp: 'SNMP',
  ipmi: 'IPMI',
  jmx: 'JMX',
};

/** The default interface: the first flagged `main`, else the first one. */
function mainInterface(host: Host): HostInterface | undefined {
  return host.interfaces.find((i) => i.main) ?? host.interfaces[0];
}

/** Severity desc, then newest first. */
const bySeverityThenNewest = (a: ProblemView, b: ProblemView): number =>
  b.severity - a.severity || b.problem.clock - a.problem.clock;

const worstRank = (h: HostView): number => h.worst ?? 0;
const byWorstHostDesc = (a: HostView, b: HostView): number => worstRank(b) - worstRank(a);
const byWorstBoardDesc = (a: BoardView, b: BoardView): number => (b.worst ?? 0) - (a.worst ?? 0);

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Floor for "time left" copy: a suppression that is nearly over still reads "1 minute". */
const MINUTE_SECONDS = 60;

/**
 * "Until removed" is a 999-day maintenance window (FAR_FUTURE_SECONDS), so any
 * window still running a month from now is open-ended as far as the reader is
 * concerned - "In maintenance · 999 days" helps nobody.
 */
export const OPEN_ENDED_SECONDS = 30 * 86_400;

/** Parse one "@assign <username> — <display name>" acknowledgement message. */
export function parseAssignment(ack: Acknowledge): Assignee | null {
  if (!ack.message.startsWith(ASSIGN_PREFIX)) return null;
  const rest = ack.message.slice(ASSIGN_PREFIX.length).trim();
  if (rest === '') return null;
  const sep = rest.indexOf(' — ');
  const username = (sep >= 0 ? rest.slice(0, sep) : rest).trim();
  const displayName = (sep >= 0 ? rest.slice(sep + 3) : '').trim() || username;
  if (username === '') return null;
  return { username, displayName, clock: ack.clock, byUserid: ack.userid };
}

/** The most recent assignment on a problem, or null. */
export function latestAssignee(acks: Acknowledge[]): Assignee | null {
  let best: Assignee | null = null;
  for (const ack of acks) {
    const parsed = parseAssignment(ack);
    if (parsed !== null && (best === null || parsed.clock >= best.clock)) best = parsed;
  }
  return best;
}

/** Display name of the most recent acknowledger (action & ACKNOWLEDGE), falling back to the latest record. */
function latestAcknowledger(acks: Acknowledge[], users: UserLookup): string | null {
  let best: Acknowledge | null = null;
  let fallback: Acknowledge | null = null;
  for (const ack of acks) {
    if (fallback === null || ack.clock >= fallback.clock) fallback = ack;
    if (
      (ack.action & ZBX_ACK_ACTION.ACKNOWLEDGE) !== 0 &&
      (best === null || ack.clock >= best.clock)
    ) {
      best = ack;
    }
  }
  const latest = best ?? fallback;
  return latest === null ? null : ackDisplayName(latest, users);
}

// ───────────────────────────── acknowledgement names ─────────────────────────────

/**
 * problem.get's `selectAcknowledges` returns only `userid` - no username, no
 * name - so `displayName` normalises to the raw id. event.get (7.x) does expand
 * the user, so a name the API already gave us always wins.
 */
export interface UserLookup {
  byId: Map<string, User>;
  byUsername: Map<string, User>;
}

export function indexUsers(users: User[] | undefined): UserLookup {
  const byId = new Map<string, User>();
  const byUsername = new Map<string, User>();
  for (const u of users ?? []) {
    if (!byId.has(u.userid)) byId.set(u.userid, u);
    if (u.username !== '' && !byUsername.has(u.username)) byUsername.set(u.username, u);
  }
  return { byId, byUsername };
}

/** The acknowledger's name, resolved through the user list when the API gave us only an id. */
function ackDisplayName(ack: Acknowledge, users: UserLookup): string {
  const given = ack.displayName.trim();
  if (given !== '' && given !== ack.userid) return given;
  const user = users.byId.get(ack.userid);
  const resolved = user?.displayName.trim();
  return resolved !== undefined && resolved !== '' ? resolved : given;
}

/**
 * An @assign message carries "<username> — <display name>", but old messages
 * (and hand-written ones) may only carry the username; fill the name in from
 * the user list when it is all we have.
 */
function resolveAssignee(assignee: Assignee | null, users: UserLookup): Assignee | null {
  if (assignee === null) return null;
  const given = assignee.displayName.trim();
  if (given !== '' && given !== assignee.username) return assignee;
  const resolved = users.byUsername.get(assignee.username)?.displayName.trim();
  if (resolved === undefined || resolved === '') return assignee;
  return { ...assignee, displayName: resolved };
}

/** Latest end among suppressions; null when any of them is open-ended (or none carries an end). */
function suppressionEnd(suppressions: Suppression[]): number | null {
  let max = Number.NEGATIVE_INFINITY;
  let seen = false;
  for (const s of suppressions) {
    if (s.until === null) return null;
    seen = true;
    if (s.until > max) max = s.until;
  }
  return seen ? max : null;
}

// ───────────────────────────── maintenance windows ─────────────────────────────

/** When the host's maintenance window ends, from the windows the store fetched. */
export function maintenanceTillOf(
  host: Host,
  windows: Readonly<Record<string, Maintenance>> | undefined,
): number | null {
  if (!host.inMaintenance || host.maintenanceid === null || windows === undefined) return null;
  const till = windows[host.maintenanceid]?.activeTill ?? 0;
  return till > 0 ? till : null;
}

/**
 * Fallback end for a window the app has not fetched (or that maintenance.get
 * refused): the suppression that window stamped on the host's own problems.
 */
export function maintenanceTillFromSuppressions(
  maintenanceid: string | null,
  suppressions: readonly Suppression[],
): number | null {
  // Right after an optimistic create the id is still the placeholder: match on
  // any window rather than on none.
  const known = maintenanceid !== null && maintenanceid !== LOCAL_MAINTENANCE_ID;
  let till: number | null = null;
  for (const s of suppressions) {
    if (s.maintenanceid === null) continue; // a manual suppression, not this window
    if (known && s.maintenanceid !== maintenanceid) continue;
    if (s.until === null) return null; // open-ended
    if (till === null || s.until > till) till = s.until;
  }
  return till;
}

/**
 * "4 hours" - how much longer a maintenance window has to run. null when the
 * end is unknown or so far away the window reads as open-ended.
 */
export function maintenanceLabelFor(till: number | null, now: number): string | null {
  if (till === null || till - now >= OPEN_ENDED_SECONDS) return null;
  return durationLabel(Math.max(till - now, MINUTE_SECONDS));
}

// ───────────────────────────── host views ─────────────────────────────

function newHostView(
  host: Host,
  kind: string,
  assignment: BoardAssignment,
  boardName: string,
  windows: Readonly<Record<string, Maintenance>> | undefined,
  now: number,
): HostView {
  const main = mainInterface(host);
  const maintenanceTill = maintenanceTillOf(host, windows);
  return {
    host,
    hostid: host.hostid,
    name: host.name || host.host,
    kind,
    boardId: assignment.boardId,
    boardName,
    byPattern: assignment.byPattern,
    problems: [],
    counted: [],
    worst: null,
    status: statusWord(null, host.inMaintenance),
    ok: true,
    inMaintenance: host.inMaintenance,
    maintenanceTill,
    maintenanceLabel: maintenanceLabelFor(maintenanceTill, now),
    primaryTemplate: host.templates[0] ?? 'No template',
    address: main ? main.ip || main.dns || 'No interface' : 'No interface',
    iface: main ? IFACE_LABEL[main.kind] : '',
  };
}

/** Once every problem has been attached: order them and roll the host up. */
function finishHostView(view: HostView, now: number): void {
  view.problems.sort(bySeverityThenNewest);
  // No window from maintenance.get: read the end off the suppressions that
  // window stamped on this host's problems instead.
  if (view.inMaintenance && view.maintenanceTill === null) {
    const till = maintenanceTillFromSuppressions(
      view.host.maintenanceid,
      view.problems.flatMap((p) => p.problem.suppressions),
    );
    view.maintenanceTill = till;
    view.maintenanceLabel = maintenanceLabelFor(till, now);
  }
  view.counted = view.problems.filter((p) => isCounted(p.problem, view.host));
  // Information (and Not classified) never make a host unhealthy - worstOf().
  view.worst = worstOf(view.counted);
  view.ok = view.worst === null;
  view.status = statusWord(view.worst, view.inMaintenance);
}

// ───────────────────────────── problem views ─────────────────────────────

/** How much longer a suppression lasts, as copy: "58 minutes" · "4 hours" (never "less than a minute"). */
function remainingLabel(until: number, now: number): string {
  return durationLabel(Math.max(until - now, MINUTE_SECONDS));
}

function buildProblemView(
  p: Problem,
  hostsById: Map<string, HostView>,
  now: number,
  users: UserLookup,
): ProblemView {
  // A trigger can span several hosts, and derive() attaches the problem to
  // every host it names. So the problem's own verdict has to be taken over all
  // of them with the same predicate the hosts use: reading hosts[0] alone would
  // let a problem sit outside the headline while one of its hosts turns red.
  const refs = p.hosts;
  // The first host the app actually knows drives the display; a hostid that
  // host.get never returned tells us a name at best.
  const knownRef = refs.find((r) => hostsById.has(r.hostid));
  const ref = knownRef ?? refs[0];
  const host = knownRef ? (hostsById.get(knownRef.hostid) ?? null) : null;
  // "In maintenance" only when EVERY named host is known and in maintenance -
  // a host the app cannot see is not evidence of a maintenance window.
  const inMaintenance =
    refs.length > 0 && refs.every((r) => hostsById.get(r.hostid)?.inMaintenance === true);
  // Counted for at least one host it names; with no host at all, counted unless
  // suppressed - isCounted(p, undefined) is the same rule with nothing known.
  const counted =
    refs.length === 0
      ? isCounted(p, undefined)
      : refs.some((r) => isCounted(p, hostsById.get(r.hostid)?.host));

  // Resolve the acknowledger's name once, here, and hand every consumer the
  // resolved record. `problem.get` returns only `userid` on its acknowledges,
  // so an unresolved one reads as a bare number - "By 14" in the detail
  // screen's history. Resolving at each call site is what let the status line
  // ("Acknowledged by Ada Dawson") and the history below it disagree.
  let anyResolved = false;
  const acknowledges = p.acknowledges.map((a) => {
    const displayName = ackDisplayName(a, users);
    if (displayName === a.displayName) return a;
    anyResolved = true;
    return { ...a, displayName };
  });
  // Keep the original object when nothing needed resolving, so the common case
  // allocates nothing and `view.problem` stays referentially stable.
  const problem = anyResolved ? { ...p, acknowledges } : p;

  const assignee = resolveAssignee(latestAssignee(acknowledges), users);
  const messages = acknowledges
    .filter(
      (a) => (a.action & ZBX_ACK_ACTION.MESSAGE) !== 0 && !a.message.startsWith(ASSIGN_PREFIX),
    )
    .sort((a, b) => a.clock - b.clock);
  const ackedBy = p.acknowledged ? latestAcknowledger(acknowledges, users) : null;
  const suppressedUntil: number | null | undefined = p.suppressed
    ? suppressionEnd(p.suppressions)
    : undefined;
  const suppressLabel =
    suppressedUntil === undefined
      ? null
      : suppressedUntil === null
        ? 'Indefinitely'
        : remainingLabel(suppressedUntil, now);

  const state: ProblemStateKind = inMaintenance
    ? 'maintenance'
    : p.suppressed
      ? 'suppressed'
      : p.acknowledged
        ? 'acked'
        : 'unacked';

  let stateText: string;
  switch (state) {
    case 'maintenance': {
      // The window the host tag shows wins, so the row and the tag agree; when
      // it is not known yet the suppression the window stamped answers instead.
      const till =
        host !== null && host.maintenanceTill !== null
          ? host.maintenanceTill
          : typeof suppressedUntil === 'number'
            ? suppressedUntil
            : null;
      const label = maintenanceLabelFor(till, now);
      stateText = label === null ? 'Maintenance' : `Maintenance · ${label}`;
      break;
    }
    case 'suppressed':
      stateText = `Suppressed · ${suppressLabel ?? 'Indefinitely'}`;
      break;
    case 'acked':
      stateText = ackedBy ? `Acked · ${shortName(ackedBy)}` : 'Acked';
      break;
    default:
      stateText = assignee ? `→ ${firstName(assignee.displayName)}` : 'Unacked';
  }

  const severityChanged = acknowledges.some(
    (a) =>
      (a.action & ZBX_ACK_ACTION.CHANGE_SEVERITY) !== 0 &&
      a.newSeverity === p.severity &&
      a.newSeverity !== a.oldSeverity,
  );

  return {
    problem,
    eventid: p.eventid,
    severity: p.severity,
    sevKey: severityKey(p.severity),
    label: severityLabel(p.severity),
    host,
    hostid: ref?.hostid ?? null,
    hostName: host?.name ?? ref?.name ?? UNKNOWN_SYSTEM_NAME,
    boardId: host?.boardId ?? null,
    boardName: host?.boardName ?? UNKNOWN_BOARD_NAME,
    age: relAge(p.clock, now),
    time: clockHM(p.clock),
    state,
    stateText,
    active: state === 'unacked',
    counted,
    linked: host !== null,
    assignee,
    messages,
    ackedBy,
    suppressedUntil,
    suppressLabel,
    canClose: p.manualClose,
    severityChanged,
  };
}

// ───────────────────────────── the unknown bucket ─────────────────────────────

/**
 * Worst counted severity of a set of problems, by the same rule hosts use:
 * Information (and Not classified) never make a system unhealthy.
 */
function worstOf(problems: readonly ProblemView[]): Severity | null {
  let worst: Severity | null = null;
  for (const p of problems) {
    if (p.severity >= 2 && (worst === null || p.severity > worst)) worst = p.severity;
  }
  return worst;
}

/**
 * Collect the counted problems that no known host accounts for.
 *
 * This is the safety net for a failed problem → host join: `problem.get`
 * carries no host, so the mapping comes from `trigger.get` + `selectHosts`, and
 * when that comes back empty (or names hostids `host.get` never returned) the
 * problem used to keep feeding the headline and the severity counts while
 * being unable to move a single host - "136 systems degraded · 469 of 469
 * hosts healthy". Grouping the strays into explicit systems puts them back in
 * `total`, keeps them out of `healthy`, and makes that sentence unreachable.
 *
 * They are grouped by the first hostid the app could not resolve; problems
 * whose trigger named no host at all share one bucket, because nothing in the
 * data says how many systems they are.
 */
function buildUnknownBucket(
  strays: readonly ProblemView[],
  hostsById: ReadonlyMap<string, HostView>,
): UnknownBucket {
  const byKey = new Map<string, UnknownSystem>();
  for (const pv of strays) {
    const ref = pv.problem.hosts.find((r) => !hostsById.has(r.hostid)) ?? null;
    const key = ref === null ? '' : ref.hostid;
    const existing = byKey.get(key);
    const system: UnknownSystem = existing ?? {
      hostid: ref?.hostid ?? null,
      name: ref === null ? UNKNOWN_SYSTEM_NAME : ref.name || ref.host || ref.hostid,
      problems: [],
      worst: null,
      status: 'OK',
      ok: true,
    };
    if (!existing) byKey.set(key, system);
    system.problems.push(pv);
  }

  const systems = [...byKey.values()];
  for (const system of systems) {
    system.problems.sort(bySeverityThenNewest);
    system.worst = worstOf(system.problems);
    system.ok = system.worst === null;
    system.status = statusWord(system.worst);
  }
  systems.sort((a, b) => (b.worst ?? 0) - (a.worst ?? 0) || a.name.localeCompare(b.name));

  const problems = [...strays].sort(bySeverityThenNewest);
  const unhealthy = systems.reduce((n, s) => n + (s.ok ? 0 : 1), 0);
  const note =
    problems.length === 0
      ? null
      : `${plural(problems.length, 'problem')} on ${plural(systems.length, 'system')} ${
          systems.length === 1 ? 'that is' : 'that are'
        } not in your Zabbix host list`;
  return { systems, problems, unhealthy, worst: worstOf(problems), note };
}

// ───────────────────────────── board views ─────────────────────────────

const UNASSIGNED_BOARD: Board = {
  id: UNASSIGNED_BOARD_ID,
  name: UNASSIGNED_BOARD_NAME,
  groups: [],
  kinds: [],
  air: false,
};

function buildSections(hosts: HostView[], order: string[]): KindSection[] {
  const byKind = new Map<string, HostView[]>();
  for (const h of hosts) {
    const list = byKind.get(h.kind);
    if (list) list.push(h);
    else byKind.set(h.kind, [h]);
  }
  const sections: KindSection[] = [];
  const emit = (kind: string): void => {
    const list = byKind.get(kind);
    if (!list) return;
    byKind.delete(kind);
    sections.push({ kind, hosts: [...list].sort(byWorstHostDesc) });
  };
  for (const kind of order) emit(kind);
  // kinds that are no longer in the rules (should not happen, but never lose a host)
  for (const kind of [...byKind.keys()]) emit(kind);
  return sections;
}

function buildBoardView(board: Board, hosts: HostView[], order: string[]): BoardView {
  const isUnassigned = board.id === UNASSIGNED_BOARD_ID;
  const problemHosts = hosts.filter((h) => !h.ok).sort(byWorstHostDesc);
  const worst = problemHosts[0]?.worst ?? null;
  const ok = worst === null;
  const n = hosts.length;

  const ruleParts: string[] = [];
  if (board.groups.length) ruleParts.push(`Host groups: ${board.groups.join(', ')}`);
  if (board.kinds.length) ruleParts.push(`Kinds: ${board.kinds.join(', ')}`);
  const rulesLine =
    ruleParts.join(' · ') || (isUnassigned ? 'Hosts that match no board' : 'No rules yet');
  const hasPattern = typeof board.pattern === 'string' && board.pattern.trim() !== '';

  return {
    board,
    id: board.id,
    name: board.name,
    air: board.air,
    isUnassigned,
    hosts,
    problemHosts,
    worst,
    ok,
    status: statusWord(worst),
    sections: buildSections(hosts, order),
    summary:
      n === 0
        ? 'No hosts match yet'
        : ok
          ? `All ${n} healthy`
          : `${problemHosts.length} of ${n} need attention`,
    rulesLine,
    ruleCount: isUnassigned ? 0 : board.groups.length + board.kinds.length + (hasPattern ? 1 : 0),
    byPatternCount: hosts.reduce((acc, h) => acc + (h.byPattern ? 1 : 0), 0),
  };
}

// ───────────────────────────── timeline ─────────────────────────────

interface TimelineResult {
  timeline: TimelineEntry[];
  lastResolvedTime: string | null;
}

/**
 * Acknowledged state for an event that has already left the problem list, so
 * `problem.acknowledged` is not available. The latest ACKNOWLEDGE /
 * UNACKNOWLEDGE wins: an undo must not be swallowed by the earlier ack.
 */
function ackedFromHistory(acks: Acknowledge[]): boolean {
  let acked = false;
  for (const a of [...acks].sort((x, y) => x.clock - y.clock)) {
    if (a.action & ZBX_ACK_ACTION.ACKNOWLEDGE) acked = true;
    if (a.action & ZBX_ACK_ACTION.UNACKNOWLEDGE) acked = false;
  }
  return acked;
}

function buildTimeline(
  events: TimelineEvent[],
  problemsById: Map<string, ProblemView>,
  now: number,
  users: UserLookup,
): TimelineResult {
  const dayStart = startOfToday(now);
  const entries: TimelineEntry[] = [];
  const seen = new Set<string>();
  let lastResolved: number | null = null;

  const pushAcks = (
    acks: Acknowledge[],
    eventid: string,
    title: string,
    hostName: string,
  ): void => {
    for (const ack of acks) {
      if (ack.clock < dayStart) continue;
      const add = (
        bit: string,
        kind: string,
        tone: TimelineTone,
        severity: Severity | null,
      ): void => {
        const id = `a:${ack.id}:${bit}`;
        if (seen.has(id)) return;
        seen.add(id);
        entries.push({
          id,
          eventid,
          clock: ack.clock,
          time: clockHM(ack.clock),
          title,
          hostName,
          kind,
          severity,
          tone,
        });
      };
      if (ack.action & ZBX_ACK_ACTION.CLOSE) add('close', 'Closed manually', 'ok', null);
      if (ack.action & ZBX_ACK_ACTION.ACKNOWLEDGE) {
        add('ack', `Acknowledged by ${shortName(ackDisplayName(ack, users))}`, 'accent', null);
      }
      if (ack.action & ZBX_ACK_ACTION.UNACKNOWLEDGE) {
        add('unack', 'Acknowledgement removed', 'neutral', null);
      }
      if (ack.action & ZBX_ACK_ACTION.SUPPRESS) add('suppress', 'Suppressed', 'neutral', null);
      if (ack.action & ZBX_ACK_ACTION.UNSUPPRESS)
        add('unsuppress', 'Unsuppressed', 'neutral', null);
      if (ack.action & ZBX_ACK_ACTION.CHANGE_SEVERITY && ack.newSeverity !== null) {
        add(
          'severity',
          `Severity changed to ${severityLabel(ack.newSeverity)}`,
          'severity',
          ack.newSeverity,
        );
      }
    }
  };

  for (const ev of events) {
    if (ev.clock < dayStart) continue;
    const hostName = ev.hosts[0]?.name ?? '';
    if (ev.kind === 'recovery') {
      entries.push({
        id: `r:${ev.eventid}`,
        eventid: ev.problemEventid ?? ev.eventid,
        clock: ev.clock,
        time: clockHM(ev.clock),
        title: ev.name,
        hostName,
        kind: 'Resolved',
        severity: null,
        tone: 'ok',
      });
      if (lastResolved === null || ev.clock > lastResolved) lastResolved = ev.clock;
      continue;
    }
    const current = problemsById.get(ev.eventid);
    const acked = current ? current.problem.acknowledged : ackedFromHistory(ev.acknowledges);
    const label = severityLabel(ev.severity);
    entries.push({
      id: `p:${ev.eventid}`,
      eventid: ev.eventid,
      clock: ev.clock,
      time: clockHM(ev.clock),
      title: ev.name,
      hostName,
      kind: acked ? `${label} · acked` : label,
      severity: ev.severity,
      tone: 'severity',
    });
    pushAcks(ev.acknowledges, ev.eventid, ev.name, hostName);
  }

  // Actions taken today on problems that may have started earlier (or whose
  // event rows came without acknowledges).
  for (const pv of problemsById.values()) {
    pushAcks(pv.problem.acknowledges, pv.eventid, pv.problem.name, pv.hostName);
  }

  entries.sort((a, b) => b.clock - a.clock);
  return {
    timeline: entries,
    lastResolvedTime: lastResolved === null ? null : clockHM(lastResolved),
  };
}

// ───────────────────────────── headline ─────────────────────────────

/**
 * How many SYSTEMS are down and how many are degraded, over every system the
 * roll-up knows: the host views plus the unknown bucket's systems.
 *
 * The headline says "systems", so it has to count systems. Tallying problems
 * instead (three triggers on one host used to read "3 systems degraded") makes
 * the headline and its own "{healthy} of {total} hosts healthy" sub-line
 * incommensurable, and lets `down + degraded` exceed `total - healthy`.
 */
export function tallySystems(worsts: Iterable<Severity | null>): {
  down: number;
  degraded: number;
} {
  let down = 0;
  let degraded = 0;
  for (const worst of worsts) {
    if (worst === null) continue;
    if (worst >= 5) down += 1;
    else if (worst >= 3) degraded += 1;
  }
  return { down, degraded };
}

function buildHeadline(
  counted: ProblemView[],
  onAir: BoardView[],
  problemCount: number,
  healthy: number,
  total: number,
  tally: { down: number; degraded: number },
): Headline {
  const { down, degraded } = tally;
  const airDown = onAir.filter((b) => b.worst !== null && b.worst >= 5).map((b) => b.name);

  let text: string;
  let tone: Headline['tone'];
  if (airDown.length) {
    text = `${airDown.join(' & ')} off air`;
    tone = 'down';
  } else if (down) {
    text = `${plural(down, 'system')} down`;
    tone = 'down';
  } else if (degraded) {
    text = `${plural(degraded, 'system')} degraded`;
    tone = 'degraded';
  } else {
    text = 'All systems healthy';
    tone = 'ok';
  }

  const suppressedCount = problemCount - counted.length;
  let sub: string;
  if (counted.length) {
    const others = Math.max(0, counted.length - (down || degraded));
    sub = `${plural(others, 'more problem')}${suppressedCount ? ` · ${suppressedCount} suppressed` : ''} · ${healthy} of ${total} hosts healthy`;
  } else if (problemCount) {
    // `healthy`, never a second `total`: this branch used to assert every host
    // was healthy no matter what the hosts said.
    sub = `${suppressedCount} suppressed · ${healthy} of ${total} hosts healthy`;
  } else {
    sub = `${total} of ${total} hosts healthy`;
  }
  return { text, tone, sub };
}

// ───────────────────────────── derive ─────────────────────────────

/** Everything the screens read. Computed on every poll; never stored. */
export function derive(input: DeriveInput): Derived {
  const { hosts, boards, kinds, now, hostGroups } = input;
  const users = indexUsers(input.users);
  const compiled = compileKinds(kinds);
  const order = kindOrder(kinds);
  const prepared = prepareBoards(boards);

  const boardById = new Map<string, Board>();
  for (const b of boards) if (!boardById.has(b.id)) boardById.set(b.id, b);

  // hosts → kind, board, view
  const hostViews: HostView[] = [];
  const hostsById = new Map<string, HostView>();
  const hostsByBoard = new Map<string, HostView[]>();
  // Disabled in Zabbix: no view, no board, no place in `total`, exactly as the
  // Zabbix front end treats it. Kept by id so the problems it still owns can be
  // told apart from problems whose host could not be resolved at all.
  const disabledHostIds = new Set<string>();
  const windows = input.maintenances;
  for (const host of hosts) {
    if (!host.enabled) {
      disabledHostIds.add(host.hostid);
      continue;
    }
    const kind = kindOf(host, compiled);
    const assignment = assignHost(host, kind, prepared);
    const boardName =
      assignment.boardId === UNASSIGNED_BOARD_ID
        ? UNASSIGNED_BOARD_NAME
        : (boardById.get(assignment.boardId)?.name ?? UNASSIGNED_BOARD_NAME);
    const view = newHostView(host, kind, assignment, boardName, windows, now);
    hostViews.push(view);
    hostsById.set(view.hostid, view);
    const list = hostsByBoard.get(view.boardId);
    if (list) list.push(view);
    else hostsByBoard.set(view.boardId, [view]);
  }

  // Zabbix stops listing a problem the moment its host is disabled, and the app
  // follows: hidden only when every host the problem names is one Zabbix told us
  // is disabled.
  //
  // Deliberately not "every named host is missing from the host list". That
  // would also swallow the problems the unknown bucket exists to catch - a
  // trigger naming a hostid `host.get` never returned, which is a broken join,
  // not a disabled host. Hiding those would turn a visibly wrong count into an
  // invisibly wrong one, which for a monitoring app is the worse failure.
  const onlyOnDisabledHosts = (refs: readonly ProblemHostRef[]): boolean =>
    refs.length > 0 && refs.every((r) => disabledHostIds.has(r.hostid));
  const problems = input.problems.filter((p) => !onlyOnDisabledHosts(p.hosts));
  const events = input.events.filter((e) => !onlyOnDisabledHosts(e.hosts));

  // problems → views, attached to every host they name
  const problemViews = problems.map((p) => buildProblemView(p, hostsById, now, users));
  for (const pv of problemViews) {
    for (const ref of pv.problem.hosts) hostsById.get(ref.hostid)?.problems.push(pv);
  }
  for (const view of hostViews) finishHostView(view, now);

  const sortedProblems = [...problemViews].sort(bySeverityThenNewest);
  const problemsById = new Map<string, ProblemView>();
  for (const pv of sortedProblems) problemsById.set(pv.eventid, pv);
  const active = sortedProblems.filter((p) => p.active);
  const acked = sortedProblems.filter((p) => !p.active);
  const counted = sortedProblems.filter((p) => p.counted);

  // Every counted problem has to land on a system. The ones no host counted -
  // because the trigger named no host, or named a hostid host.get never
  // returned - go into an explicit bucket instead of being silently weightless.
  const accountedFor = new Set<string>();
  for (const view of hostViews) for (const pv of view.counted) accountedFor.add(pv.eventid);
  const unknown = buildUnknownBucket(
    counted.filter((p) => !accountedFor.has(p.eventid)),
    hostsById,
  );

  // boards: configured order, Unassigned last when it has hosts
  const boardViews: BoardView[] = boards.map((b) =>
    buildBoardView(b, hostsByBoard.get(b.id) ?? [], order),
  );
  const unassignedHosts = hostsByBoard.get(UNASSIGNED_BOARD_ID);
  if (unassignedHosts && unassignedHosts.length) {
    boardViews.push(buildBoardView(UNASSIGNED_BOARD, unassignedHosts, order));
  }
  const boardsById = new Map<string, BoardView>();
  for (const bv of boardViews) if (!boardsById.has(bv.id)) boardsById.set(bv.id, bv);
  const onAir = boardViews.filter((b) => b.air);
  const infra = boardViews.filter((b) => !b.air).sort(byWorstBoardDesc);

  // Totals. An unknown system is part of `total` and never part of `healthy`:
  // the app has not evaluated it, and an unevaluated system must not be
  // reported as a positive.
  const total = hostViews.length + unknown.systems.length;
  let healthy = 0;
  for (const h of hostViews) if (h.ok) healthy += 1;
  const suppressedCount = sortedProblems.length - counted.length;

  const sevTally = new Map<string, number>();
  for (const p of counted) sevTally.set(p.sevKey, (sevTally.get(p.sevKey) ?? 0) + 1);
  const sevCounts: SevCount[] = SEVERITY_KEYS.map((key) => ({
    key,
    label: SEV_KEY_SHORT[key],
    n: sevTally.get(key) ?? 0,
  }));

  const airOk = onAir.filter((b) => b.ok).length;
  const onAirSummary =
    onAir.length === 0
      ? 'No on-air boards'
      : airOk === onAir.length
        ? `All ${onAir.length} on air`
        : `${onAir.length - airOk} of ${onAir.length} need attention`;

  let groupCount: number;
  if (hostGroups) {
    groupCount = hostGroups.length;
  } else {
    const names = new Set<string>();
    for (const h of hosts) for (const g of h.groups) names.add(g.name);
    groupCount = names.size;
  }

  let worstActive: Severity | null = null;
  for (const p of active)
    if (worstActive === null || p.severity > worstActive) worstActive = p.severity;

  const tally = tallySystems([
    ...hostViews.map((h) => h.worst),
    ...unknown.systems.map((s) => s.worst),
  ]);
  const headline = buildHeadline(counted, onAir, sortedProblems.length, healthy, total, tally);
  const { timeline, lastResolvedTime } = buildTimeline(events, problemsById, now, users);

  return {
    now,
    hostViews,
    hostsById,
    boards: boardViews,
    boardsById,
    onAir,
    infra,
    problems: sortedProblems,
    problemsById,
    active,
    acked,
    counted,
    unknown,
    headline,
    sevCounts,
    total,
    healthy,
    suppressedCount,
    onAirSummary,
    groupCount,
    worstActive,
    timeline,
    lastResolvedTime,
  };
}
