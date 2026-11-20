/**
 * Allclear roll-up model - the vocabulary shared by the model (pure
 * functions), the store (state + actions) and the screens.
 *
 * Nothing here is org-specific: boards and kinds are user data.
 */
import type {
  Acknowledge,
  Assignee,
  Host,
  HostGroup,
  Maintenance,
  Problem,
  Severity,
  TimelineEvent,
  User,
} from '@allclear/zabbix-client';
import type { CriticalSoundKey } from './sounds';

// ───────────────────────────── boards & kinds (user data) ─────────────────────────────

/**
 * A board rolls hosts up into one tile/row. A host belongs to the FIRST board
 * whose `groups` intersect the host's host groups OR whose `kinds` include the
 * host's kind. `pattern` (case-insensitive regex on the host name) is a
 * fallback only: it claims a host that NO board matched by group or kind.
 * `air: true` boards render as tiles in On air; the rest form Infrastructure.
 */
export interface Board {
  id: string;
  name: string;
  groups: string[];
  kinds: string[];
  pattern?: string;
  air: boolean;
}

export interface BoardsFile {
  $schema?: string;
  version: 1;
  boards: Board[];
  notes?: string;
}

/** Kind = device class derived from template names + host name, first match wins. */
export interface KindRule {
  kind: string;
  /** JavaScript regex source, applied case-insensitively to "<host name> <template names>" */
  pattern: string;
}

export interface KindsFile {
  $schema?: string;
  version: 1;
  kinds: KindRule[];
  notes?: string;
}

export const OTHER_KIND = 'Other';
/**
 * Placeholder maintenanceid a host carries between the optimistic "in
 * maintenance" patch and maintenance.create answering with the real id.
 */
export const LOCAL_MAINTENANCE_ID = 'local-pending';
export const UNASSIGNED_BOARD_ID = '__unassigned';
export const UNASSIGNED_BOARD_NAME = 'Unassigned hosts';
/** Display name for problems whose trigger named no host at all. */
export const UNKNOWN_SYSTEM_NAME = 'Unknown host';
/** Board name shown on a problem row whose host is not in the host list. */
export const UNKNOWN_BOARD_NAME = 'Not in host list';

// ───────────────────────────── severity vocabulary ─────────────────────────────

export type SeverityKey = 'disaster' | 'high' | 'average' | 'warning' | 'info';
export const SEVERITY_KEYS: readonly SeverityKey[] = [
  'disaster',
  'high',
  'average',
  'warning',
  'info',
] as const;

export type StatusWord = 'OK' | 'Warning' | 'Degraded' | 'Down' | 'Maintenance';
export type HeadlineTone = 'ok' | 'degraded' | 'down';

// ───────────────────────────── preferences ─────────────────────────────

export interface Prefs {
  notif: Record<SeverityKey, boolean>;
  /** Hosts tab: list boards that currently match no host. Off hides them. */
  showEmptyBoards: boolean;
  /**
   * Which tone a critical alert uses on this device. Only a new Disaster on an
   * EAS transmitter group is ever critical, so this changes one notification
   * and no other. See model/sounds.ts.
   */
  criticalSound: CriticalSoundKey;
  /** problem.get cadence while foregrounded */
  pollSeconds: number;
  /** host.get cadence */
  hostsPollSeconds: number;
}

export const DEFAULT_PREFS: Prefs = {
  notif: { disaster: true, high: true, average: true, warning: false, info: false },
  showEmptyBoards: false,
  criticalSound: 'default',
  pollSeconds: 30,
  hostsPollSeconds: 300,
};

// ───────────────────────────── derived views (never stored) ─────────────────────────────

export type ProblemStateKind = 'unacked' | 'acked' | 'suppressed' | 'maintenance';

export interface ProblemView {
  problem: Problem;
  eventid: string;
  severity: Severity;
  sevKey: SeverityKey;
  /** "Disaster" … "Information" (Not classified is shown as Information) */
  label: string;
  host: HostView | null;
  hostid: string | null;
  hostName: string;
  boardId: string | null;
  boardName: string;
  /** e.g. "12m", "1h", "2d" */
  age: string;
  /** "HH:MM" local */
  time: string;
  state: ProblemStateKind;
  /** "Unacked" · "Acked · Sam O." · "Suppressed · 1 hour" · "Maintenance · 4 hours" · "→ Marcus" */
  stateText: string;
  /** not acknowledged, not suppressed, host not in maintenance */
  active: boolean;
  /** counts toward board status, headline and severity counts */
  counted: boolean;
  /**
   * The problem names at least one host that `host.get` returned. False means
   * the app cannot attribute it to anything it knows: it is still counted, and
   * it is carried in `Derived.unknown` so it can never be lost.
   */
  linked: boolean;
  assignee: Assignee | null;
  /** acknowledgement messages (action & MESSAGE) excluding @assign records, oldest first */
  messages: Acknowledge[];
  /** latest acknowledger's display name */
  ackedBy: string | null;
  /** unix seconds; null = indefinitely; undefined = not suppressed */
  suppressedUntil: number | null | undefined;
  /** remaining suppression as a duration: "58 minutes" · "4 hours" · "Indefinitely"; null = not suppressed */
  suppressLabel: string | null;
  canClose: boolean;
  /** severity differs from the trigger's (changed on this event) */
  severityChanged: boolean;
}

export interface HostView {
  host: Host;
  hostid: string;
  name: string;
  kind: string;
  boardId: string;
  boardName: string;
  /** claimed by the board's name pattern rather than by group/kind */
  byPattern: boolean;
  /** every problem on this host, severity desc */
  problems: ProblemView[];
  /** problems that count (not suppressed, host not in maintenance), severity desc */
  counted: ProblemView[];
  /** worst counted severity ≥ Warning; Information-level problems do not make a host unhealthy */
  worst: Severity | null;
  status: StatusWord;
  ok: boolean;
  inMaintenance: boolean;
  /**
   * unix seconds when the maintenance window ends, or null when nothing says.
   * `host.get` has no end time, so this comes from the windows the store
   * fetched with maintenance.get, falling back to the suppression the window
   * stamped on this host's problems.
   */
  maintenanceTill: number | null;
  /** "4 hours" - how much longer the window runs; null when unknown or open-ended */
  maintenanceLabel: string | null;
  primaryTemplate: string;
  /** main interface ip or dns, or "No interface" */
  address: string;
  /** "SNMP" · "Zabbix agent" · "IPMI" · "JMX" · "" */
  iface: string;
}

export interface KindSection {
  kind: string;
  hosts: HostView[];
}

export interface BoardView {
  board: Board;
  id: string;
  name: string;
  air: boolean;
  isUnassigned: boolean;
  hosts: HostView[];
  /** hosts that are not ok, worst first */
  problemHosts: HostView[];
  worst: Severity | null;
  ok: boolean;
  status: StatusWord;
  /** hosts grouped by kind in kind order; problem hosts first inside each */
  sections: KindSection[];
  /** "All 14 healthy" · "3 of 14 need attention" */
  summary: string;
  /** "Host groups: … · Kinds: …" or "Hosts that match no board" */
  rulesLine: string;
  ruleCount: number;
  byPatternCount: number;
}

/**
 * One system the roll-up counts but cannot name: a hostid a problem referred to
 * that `host.get` never returned, or - when the trigger came back with no host
 * at all - the single "unidentified" bucket those problems share.
 *
 * Deliberately NOT a HostView: it never enters `hostViews`, a board, host
 * search or the host detail screen, because the app knows nothing about it
 * beyond the problems that name it. It exists so that a problem the app counts
 * always has a system to count against, and so the headline can never claim
 * degraded systems while every known host reads healthy.
 */
export interface UnknownSystem {
  /** the hostid the trigger named, or null when it named no host at all */
  hostid: string | null;
  /** the trigger's own name for it, or "Unknown host" */
  name: string;
  /** its counted problems, severity desc */
  problems: ProblemView[];
  /** worst counted severity ≥ Warning; Information never makes a system unhealthy */
  worst: Severity | null;
  status: StatusWord;
  ok: boolean;
}

/** Every counted problem that no known host accounts for, grouped by system. */
export interface UnknownBucket {
  systems: UnknownSystem[];
  /** every counted problem in the bucket, severity desc */
  problems: ProblemView[];
  /** systems whose worst counted severity is ≥ Warning */
  unhealthy: number;
  worst: Severity | null;
  /** "194 problems on 1 system that is not in your Zabbix host list"; null when empty */
  note: string | null;
}

export type TimelineTone = 'severity' | 'ok' | 'accent' | 'neutral';

export interface TimelineEntry {
  id: string;
  eventid: string;
  clock: number;
  /** "HH:MM" */
  time: string;
  title: string;
  hostName: string;
  /** "Disaster" · "Disaster · acked" · "Resolved" · "Acknowledged" · "Suppressed" · "Closed manually" */
  kind: string;
  severity: Severity | null;
  tone: TimelineTone;
}

export interface SevCount {
  key: SeverityKey;
  label: string;
  n: number;
}

export interface Headline {
  text: string;
  tone: HeadlineTone;
  sub: string;
}

export interface Derived {
  now: number;
  hostViews: HostView[];
  hostsById: Map<string, HostView>;
  /** boards in configured order, plus the Unassigned board last when non-empty */
  boards: BoardView[];
  boardsById: Map<string, BoardView>;
  onAir: BoardView[];
  /** infrastructure boards sorted worst first */
  infra: BoardView[];
  /** every problem, severity desc then newest first */
  problems: ProblemView[];
  problemsById: Map<string, ProblemView>;
  active: ProblemView[];
  /** acknowledged, suppressed or in maintenance */
  acked: ProblemView[];
  counted: ProblemView[];
  /**
   * Counted problems no known host accounts for, kept as an explicit bucket
   * rather than dropped. Its systems are part of `total` and are never part of
   * `healthy`, so the headline and the "{healthy} of {total}" sub-line stay two
   * projections of the same set.
   */
  unknown: UnknownBucket;
  headline: Headline;
  sevCounts: SevCount[];
  /** known hosts + unknown systems */
  total: number;
  /** known hosts with no counted problem ≥ Warning; an unknown system is never healthy */
  healthy: number;
  suppressedCount: number;
  /** "All 11 on air" · "2 of 11 need attention" */
  onAirSummary: string;
  groupCount: number;
  /** worst severity among active problems; drives the tab badge colour */
  worstActive: Severity | null;
  timeline: TimelineEntry[];
  /** "HH:MM" of the most recent recovery today, for the empty state */
  lastResolvedTime: string | null;
}

export interface DeriveInput {
  hosts: Host[];
  problems: Problem[];
  events: TimelineEvent[];
  boards: Board[];
  kinds: KindRule[];
  /** unix seconds */
  now: number;
  hostGroups?: HostGroup[];
  /**
   * Maintenance windows by maintenanceid, as the store fetched them with
   * maintenance.get. `host.get` carries `maintenanceid` but no end time, so
   * without these a host in maintenance can only say "In maintenance".
   */
  maintenances?: Readonly<Record<string, Maintenance>>;
  /**
   * Known users, used to put a name on an acknowledgement. problem.get's
   * `selectAcknowledges` returns only `userid`, so without this the state line
   * would read "Acked · 7".
   */
  users?: User[];
}
