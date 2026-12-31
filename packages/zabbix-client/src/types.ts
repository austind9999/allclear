/**
 * Zabbix API types.
 *
 * Two layers live here:
 *  - `Zbx*`   wire-level shapes exactly as the Zabbix JSON-RPC API returns them
 *             (every scalar is a string; 6.0 and 7.x differences are noted).
 *  - Domain   normalised shapes the app consumes (numbers are numbers, booleans
 *             are booleans, hosts are joined onto problems).
 *
 * Severity: Zabbix 0 Not classified · 1 Information · 2 Warning · 3 Average ·
 * 4 High · 5 Disaster. The app hides Not classified from the counts but lists
 * it under Information.
 */

// ───────────────────────────── wire level ─────────────────────────────

export interface ZbxRpcRequest {
  jsonrpc: '2.0';
  method: string;
  params: unknown;
  id: number;
  /** Zabbix 6.0 style auth (removed in 7.2; 7.x prefers `Authorization: Bearer`). */
  auth?: string | null;
}

export interface ZbxRpcError {
  code: number;
  message: string;
  data?: string;
}

export interface ZbxRpcResponse<T = unknown> {
  jsonrpc: '2.0';
  result?: T;
  error?: ZbxRpcError;
  id: number;
}

export interface ZbxLoginResult {
  sessionid: string;
  userid: string;
  username: string;
  name: string;
  surname: string;
  roleid: string;
  /** 1 user · 2 admin · 3 super admin */
  type: string;
  url?: string;
  autologin?: string;
  autologout?: string;
  lang?: string;
  theme?: string;
  timezone?: string;
  debug_mode?: string;
  gui_access?: string;
  /** 7.x */
  userdirectoryid?: string;
}

export interface ZbxHostGroup {
  groupid: string;
  name: string;
}

export interface ZbxInterface {
  interfaceid?: string;
  hostid?: string;
  ip: string;
  dns: string;
  /** 1 agent · 2 SNMP · 3 IPMI · 4 JMX */
  type: string;
  /** '1' when this is the default interface of its type */
  main: string;
  useip?: string;
  port?: string;
}

export interface ZbxTemplateRef {
  templateid?: string;
  name: string;
}

export interface ZbxHost {
  hostid: string;
  /** technical name */
  host: string;
  /** visible name */
  name: string;
  /** '0' monitored · '1' not monitored */
  status: string;
  /** '0' no maintenance · '1' in effect */
  maintenance_status: string;
  maintenanceid: string;
  maintenance_from?: string;
  /** 7.x: selectHostGroups */
  hostgroups?: ZbxHostGroup[];
  /** 6.0: selectGroups */
  groups?: ZbxHostGroup[];
  parentTemplates?: ZbxTemplateRef[];
  interfaces?: ZbxInterface[];
}

export interface ZbxTag {
  tag: string;
  value: string;
}

/**
 * event.acknowledge action bit values (combine by OR):
 * 1 close · 2 acknowledge · 4 message · 8 change severity · 16 unacknowledge ·
 * 32 suppress · 64 unsuppress · 128 change rank to cause · 256 change rank to symptom
 */
export const ZBX_ACK_ACTION = {
  CLOSE: 1,
  ACKNOWLEDGE: 2,
  MESSAGE: 4,
  CHANGE_SEVERITY: 8,
  UNACKNOWLEDGE: 16,
  SUPPRESS: 32,
  UNSUPPRESS: 64,
} as const;

export interface ZbxAcknowledge {
  acknowledgeid: string;
  userid: string;
  eventid: string;
  clock: string;
  message: string;
  action: string;
  old_severity: string;
  new_severity: string;
  suppress_until?: string;
  /** present when the API expands user data (7.x does by default) */
  username?: string;
  name?: string;
  surname?: string;
}

export interface ZbxSuppressionData {
  maintenanceid: string;
  /** unix seconds; '0' = indefinitely (manual suppression) */
  suppress_until: string;
  userid?: string;
}

export interface ZbxProblem {
  eventid: string;
  source: string;
  object: string;
  /** triggerid when source=0/object=0 */
  objectid: string;
  clock: string;
  ns: string;
  r_eventid: string;
  r_clock: string;
  r_ns?: string;
  correlationid: string;
  userid: string;
  name: string;
  /** '0' | '1' */
  acknowledged: string;
  severity: string;
  opdata: string;
  /** '0' | '1' */
  suppressed: string;
  cause_eventid?: string;
  urls?: { name: string; url: string }[];
  tags?: ZbxTag[];
  acknowledges?: ZbxAcknowledge[];
  suppression_data?: ZbxSuppressionData[];
}

export interface ZbxTrigger {
  triggerid: string;
  description: string;
  /** severity 0–5 */
  priority: string;
  /** '1' when the trigger allows manual close */
  manual_close: string;
  /** '0' enabled, '1' disabled. Absent on a server that was not asked for it. */
  status?: string;
  url?: string;
  hosts?: Pick<ZbxHost, 'hostid' | 'host' | 'name'>[];
}

export interface ZbxEvent {
  eventid: string;
  source: string;
  object: string;
  objectid: string;
  clock: string;
  ns: string;
  /** 0 OK/recovery · 1 PROBLEM */
  value: string;
  acknowledged: string;
  severity: string;
  name: string;
  r_eventid: string;
  opdata?: string;
  suppressed?: string;
  hosts?: Pick<ZbxHost, 'hostid' | 'host' | 'name'>[];
  acknowledges?: ZbxAcknowledge[];
  tags?: ZbxTag[];
}

export interface ZbxItem {
  itemid: string;
  hostid?: string;
  name: string;
  key_?: string;
  lastvalue: string;
  lastclock: string;
  units: string;
  /** 0 float · 1 char · 2 log · 3 unsigned · 4 text */
  value_type: string;
  tags?: ZbxTag[];
}

export interface ZbxHistoryPoint {
  itemid: string;
  clock: string;
  value: string;
  ns?: string;
}

/** trend.get row (hourly aggregates) */
export interface ZbxTrend {
  itemid: string;
  clock: string;
  num: string;
  value_min: string;
  value_avg: string;
  value_max: string;
}

export interface ZbxUser {
  userid: string;
  username: string;
  name: string;
  surname: string;
  roleid?: string;
}

export interface ZbxMaintenance {
  maintenanceid: string;
  name: string;
  active_since: string;
  active_till: string;
  /** 0 with data collection · 1 without */
  maintenance_type?: string;
  description?: string;
  hosts?: { hostid: string }[];
  timeperiods?: ZbxTimePeriod[];
}

export interface ZbxTimePeriod {
  /** 0 one time only */
  timeperiod_type: number | string;
  start_date: number | string;
  /** seconds */
  period: number | string;
}

// ───────────────────────────── domain level ─────────────────────────────

export type Severity = 0 | 1 | 2 | 3 | 4 | 5;

export const SEVERITY_NAMES: Record<Severity, string> = {
  0: 'Not classified',
  1: 'Information',
  2: 'Warning',
  3: 'Average',
  4: 'High',
  5: 'Disaster',
};

export type InterfaceKind = 'agent' | 'snmp' | 'ipmi' | 'jmx';

export interface HostGroup {
  groupid: string;
  name: string;
}

export interface HostInterface {
  ip: string;
  dns: string;
  kind: InterfaceKind;
  main: boolean;
}

export interface Host {
  hostid: string;
  /** technical host name */
  host: string;
  /** visible name (falls back to `host`) */
  name: string;
  enabled: boolean;
  inMaintenance: boolean;
  maintenanceid: string | null;
  /** unix seconds when maintenance started, if known */
  maintenanceFrom: number | null;
  groups: HostGroup[];
  /** parent template names */
  templates: string[];
  interfaces: HostInterface[];
}

export interface Acknowledge {
  id: string;
  userid: string;
  username: string | null;
  /** "Name Surname", or username, or userid when nothing else is known */
  displayName: string;
  clock: number;
  message: string;
  /** bit set of ZBX_ACK_ACTION */
  action: number;
  oldSeverity: Severity | null;
  newSeverity: Severity | null;
  /** unix seconds; 0 = indefinitely; null when not a suppress action */
  suppressUntil: number | null;
}

export interface Suppression {
  maintenanceid: string | null;
  /** unix seconds; null = indefinitely */
  until: number | null;
}

export interface ProblemHostRef {
  hostid: string;
  host: string;
  name: string;
}

export interface Problem {
  eventid: string;
  triggerid: string;
  name: string;
  severity: Severity;
  /** unix seconds */
  clock: number;
  acknowledged: boolean;
  suppressed: boolean;
  suppressions: Suppression[];
  opdata: string;
  tags: ZbxTag[];
  acknowledges: Acknowledge[];
  hosts: ProblemHostRef[];
  /** from trigger.manual_close */
  manualClose: boolean;
  /** trigger description with macros expanded */
  triggerDescription: string;
  triggerUrl: string | null;
}

export interface TimelineEvent {
  eventid: string;
  clock: number;
  /** 'problem' when Zabbix value=1, 'recovery' when value=0 */
  kind: 'problem' | 'recovery';
  severity: Severity;
  name: string;
  hosts: ProblemHostRef[];
  acknowledges: Acknowledge[];
  /** for recovery events: the problem event this resolves */
  problemEventid: string | null;
  /**
   * The trigger behind this event, when there is one.
   *
   * Needed to build a `tr_events.php` link, which takes a triggerid as well as
   * an eventid. A resolved event is never in `problem.get`'s answer, so this is
   * the only place its triggerid can come from - without it "Open in Zabbix" on
   * a resolved problem has nothing to link to.
   *
   * Null when the event is not about a trigger. `event.get` reports that with
   * `object`, and `objectid` means something different for each kind, so it
   * must not be read as a triggerid unconditionally.
   */
  triggerid: string | null;
}

export interface Item {
  itemid: string;
  hostid: string | null;
  name: string;
  key: string;
  lastValue: string;
  lastClock: number;
  units: string;
  valueType: 0 | 1 | 2 | 3 | 4;
  tags: ZbxTag[];
}

export interface HistoryPoint {
  clock: number;
  value: number;
}

export interface TrendPoint {
  clock: number;
  num: number;
  min: number;
  avg: number;
  max: number;
}

export interface User {
  userid: string;
  username: string;
  name: string;
  surname: string;
  displayName: string;
}

export interface Maintenance {
  maintenanceid: string;
  name: string;
  activeSince: number;
  activeTill: number;
}

export interface Session {
  /** normalised server origin + path, no trailing slash, e.g. https://zabbix.example.com */
  server: string;
  sessionid: string;
  userid: string;
  username: string;
  name: string;
  surname: string;
  displayName: string;
  roleid: string | null;
  /** 1 user · 2 admin · 3 super admin */
  type: 1 | 2 | 3;
  /** e.g. "7.0.3" */
  apiVersion: string;
}

export interface Assignee {
  username: string;
  displayName: string;
  clock: number;
  byUserid: string;
}

// ───────────────────────────── transport ─────────────────────────────

export interface TransportResponse {
  status: number;
  json: unknown;
}

/**
 * The client only needs one thing from the platform: POST JSON somewhere and
 * get JSON back. Browser builds use `fetch` (Zabbix sends no CORS headers, so
 * a reverse proxy is needed there); native builds implement this with the
 * Capacitor HTTP plugin; tests and demo mode use an in-memory transport.
 */
export interface Transport {
  post(url: string, body: unknown, headers: Record<string, string>): Promise<TransportResponse>;
}

// ───────────────────────────── client ─────────────────────────────

export class ZabbixApiError extends Error {
  readonly code: number;
  readonly data: string | undefined;
  readonly method: string;
  constructor(method: string, error: ZbxRpcError) {
    super(`${method}: ${error.message}${error.data ? ` - ${error.data}` : ''}`);
    this.name = 'ZabbixApiError';
    this.code = error.code;
    this.data = error.data;
    this.method = method;
  }
  /** True when the server rejected the session (re-login needed). */
  get isNotAuthorised(): boolean {
    return (
      this.code === -32602 ||
      /not authori[sz]ed|session terminated|re-?login/i.test(`${this.message} ${this.data ?? ''}`)
    );
  }
}

export class ZabbixTransportError extends Error {
  readonly status: number | null;
  /**
   * The response arrived but was not JSON. Usually a proxy, captive portal or
   * single-page-app fallback answering instead of `api_jsonrpc.php` - callers
   * can say so rather than blaming the server address.
   */
  readonly nonJson: boolean;
  constructor(message: string, status: number | null = null, nonJson = false) {
    super(message);
    this.name = 'ZabbixTransportError';
    this.status = status;
    this.nonJson = nonJson;
  }
}

export interface MaintenanceRequest {
  /** unix seconds */
  since: number;
  /**
   * unix seconds. Zabbix requires an end, so "until removed" is expressed by
   * the caller as a far-future timestamp (see FAR_FUTURE_SECONDS).
   */
  till: number;
  /** who created it - goes into the maintenance name "Allclear · <host> · <actor>" */
  actor: string;
}

export interface ZabbixClientOptions {
  /** Anything the user typed: "zabbix.example.com", "https://zabbix.example.com/zabbix/" ... */
  server: string;
  transport: Transport;
  /** Resume an existing session (from the keychain). */
  sessionid?: string | null;
  /** Skip the apiinfo.version round-trip when already known. */
  version?: string | null;
  /** Injectable clock for tests; returns unix seconds. */
  now?: () => number;
  /** Request timeout in ms (transport implementations may honour it). */
  timeoutMs?: number;
}

export interface ZabbixClient {
  /** normalised server URL (no trailing slash) */
  readonly server: string;
  /** e.g. "7.0.3" once known */
  readonly version: string | null;
  readonly sessionid: string | null;
  /**
   * What this server version supports. `manualSuppress` (event.acknowledge
   * actions 32/64 and `suppress_until`) needs Zabbix >= 6.2 and reads false
   * while the version is still unknown.
   */
  readonly capabilities: { manualSuppress: boolean };

  // session
  apiVersion(): Promise<string>;
  login(username: string, password: string): Promise<Session>;
  /** user.checkAuthentication - returns the refreshed session or null when it is no longer valid. */
  resume(sessionid: string): Promise<Session | null>;
  logout(): Promise<void>;

  // reads
  /** hostgroup.get with_hosts:true -> empty array means "no host access" */
  getHostGroups(): Promise<HostGroup[]>;
  /** problem.get joined with trigger.get (hosts + manual_close) */
  getProblems(): Promise<Problem[]>;
  /** host.get, monitored hosts only */
  getHosts(): Promise<Host[]>;
  getItems(hostid: string): Promise<Item[]>;
  getHistory(
    item: Pick<Item, 'itemid' | 'valueType'>,
    from: number,
    to?: number,
    limit?: number,
  ): Promise<HistoryPoint[]>;
  /** trend.get hourly aggregates (numeric items only) - used for 30-day availability */
  getTrends(item: Pick<Item, 'itemid'>, from: number, to?: number): Promise<TrendPoint[]>;
  /** event.get for the timeline (trigger events, both problem and recovery) */
  getEvents(from: number, to?: number): Promise<TimelineEvent[]>;
  /**
   * event.get for specific ids, resolved events included - the only way to see
   * a problem that `problem.get` has already dropped. Follows `r_eventid`, so
   * the result carries the recovery event too and therefore the time it
   * resolved.
   */
  getEventsByIds(eventids: string[]): Promise<TimelineEvent[]>;
  getUsers(): Promise<User[]>;
  /**
   * maintenance.get for known windows. `host.get` carries `maintenanceid` and
   * `maintenance_from` but no end, so this is the only way to say how much
   * longer a window has to run ("In maintenance · 4 hours"). An empty list of
   * ids resolves to an empty array without a round-trip.
   */
  getMaintenances(maintenanceids: string[]): Promise<Maintenance[]>;

  // writes - all via event.acknowledge unless noted
  acknowledge(eventids: string[], message?: string): Promise<void>;
  unacknowledge(eventids: string[]): Promise<void>;
  addMessage(eventids: string[], message: string): Promise<void>;
  changeSeverity(eventids: string[], severity: Severity): Promise<void>;
  /**
   * until: unix seconds, or 0 for indefinitely. Throws a ZabbixApiError when
   * the server predates 6.2 (see `capabilities.manualSuppress`).
   */
  suppress(eventids: string[], until: number): Promise<void>;
  /** Throws a ZabbixApiError when the server predates 6.2. */
  unsuppress(eventids: string[]): Promise<void>;
  /** only when Problem.manualClose */
  close(eventids: string[], message?: string): Promise<void>;
  /** No native field: writes an acknowledgement message "@assign <username> — <display name>" */
  assign(eventids: string[], user: Pick<User, 'username' | 'displayName'>): Promise<void>;
  createMaintenance(
    host: Pick<Host, 'hostid' | 'name'>,
    req: MaintenanceRequest,
  ): Promise<Maintenance>;
  /**
   * maintenance.update active_till: now. `hostids` are the hosts currently in
   * the maintenance window: maintenance.update replaces the host/group list and
   * rejects an update that would leave it empty, so they must be sent back.
   */
  endMaintenance(maintenanceid: string, hostids: string[]): Promise<void>;

  // deep links into the Zabbix frontend
  links: {
    problem(p: Pick<Problem, 'eventid' | 'triggerid'>): string;
    host(h: Pick<Host, 'hostid' | 'host'>): string;
    latestData(h: Pick<Host, 'hostid'>): string;
  };
}

/**
 * "Until removed" maintenance: since + 999 days.
 *
 * Zabbix caps a one-time time period at 999 days 23:59 (MAX_PERIOD_SECONDS), so
 * anything longer is rejected outright - 999 whole days is the longest round
 * number that always fits.
 */
export const FAR_FUTURE_SECONDS = 86_313_600;

/** Zabbix rejects a one-time maintenance period shorter than 5 minutes. */
export const MIN_PERIOD_SECONDS = 300;

/** Zabbix maximum one-time maintenance period: 999 days 23:59. */
export const MAX_PERIOD_SECONDS = 86_399_940;

/** Prefix of the acknowledgement message that carries an assignment. */
export const ASSIGN_PREFIX = '@assign ';
