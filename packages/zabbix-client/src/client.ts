/**
 * The ZabbixClient over a Transport, with version shims.
 *
 * Shims (decided from apiinfo.version, major.minor):
 *  - auth: >= 7.0 sends `Authorization: Bearer <sessionid>` and no `auth` body
 *    field (7.2 removed body auth; 7.0 accepts both); < 7.0 sends `auth` in the body.
 *  - host.get: `selectHostGroups` / `hostgroups` (>= 6.2) vs `selectGroups` / `groups` (6.0).
 *  - user.login always uses `username` (>= 5.4).
 *  - apiinfo.version, user.login and user.checkAuthentication are sent WITHOUT
 *    auth (no header, no body field) - Zabbix rejects auth on those methods.
 */
import {
  linkRecoveryEvents,
  normalizeEvent,
  normalizeHost,
  normalizeItem,
  normalizeMaintenance,
  normalizeProblem,
  normalizeSession,
  normalizeTrend,
  normalizeUser,
  toNumber,
} from './normalize';
import type {
  Acknowledge,
  Assignee,
  HistoryPoint,
  Host,
  HostGroup,
  Item,
  Maintenance,
  MaintenanceRequest,
  Problem,
  ProblemHostRef,
  Session,
  Severity,
  TimelineEvent,
  TrendPoint,
  User,
  ZabbixClient,
  ZabbixClientOptions,
  ZbxEvent,
  ZbxHistoryPoint,
  ZbxHost,
  ZbxHostGroup,
  ZbxItem,
  ZbxLoginResult,
  ZbxMaintenance,
  ZbxProblem,
  ZbxRpcRequest,
  ZbxRpcResponse,
  ZbxTrend,
  ZbxTrigger,
  ZbxUser,
} from './types';
import {
  ASSIGN_PREFIX,
  MAX_PERIOD_SECONDS,
  MIN_PERIOD_SECONDS,
  ZBX_ACK_ACTION,
  ZabbixApiError,
  ZabbixTransportError,
} from './types';

export const API_PATH = '/api_jsonrpc.php';
/** Zabbix limits maintenance names to 128 characters. */
export const MAINTENANCE_NAME_MAX = 128;
/** Separator between username and display name in an @assign message (em dash U+2014). */
export const ASSIGN_SEPARATOR = ' — ';
/**
 * Cap on the one `event.get` that recovers hosts for problems `trigger.get`
 * answered without any - the same ceiling `getEvents` uses, so a server that
 * strands every problem still costs exactly one bounded extra call per poll.
 */
export const MAX_HOST_RECOVERY_EVENTS = 500;

/**
 * "zabbix.example.com" → "https://zabbix.example.com";
 * "https://z.example.com/zabbix/" → "https://z.example.com/zabbix";
 * "http://10.0.0.5/api_jsonrpc.php" → "http://10.0.0.5". Throws on garbage.
 */
export function normalizeServerUrl(input: string): string {
  const trimmed = (input ?? '').trim();
  if (!trimmed) throw new Error('Server URL is empty');
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const withScheme = hasScheme ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Not a valid server URL: "${input}"`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(
      `Unsupported URL scheme "${url.protocol.replace(/:$/, '')}" - use http or https`,
    );
  }
  if (!url.hostname) throw new Error(`Not a valid server URL: "${input}"`);
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/api_jsonrpc\.php$/i, '').replace(/\/+$/, '');
  return `${url.origin}${path}`;
}

/**
 * Latest "@assign <username> — <display name>" acknowledgement message wins
 * (by clock, then by position). Returns null when nobody has been assigned.
 */
export function parseAssignee(acknowledges: Acknowledge[]): Assignee | null {
  let latest: Acknowledge | null = null;
  for (const a of acknowledges) {
    if (!a.message.startsWith(ASSIGN_PREFIX)) continue;
    if (!latest || a.clock >= latest.clock) latest = a;
  }
  if (!latest) return null;
  const rest = latest.message.slice(ASSIGN_PREFIX.length).trim();
  if (!rest) return null;
  const sep = rest.indexOf(ASSIGN_SEPARATOR.trim());
  const username = (sep >= 0 ? rest.slice(0, sep) : rest).trim();
  const displayName = (sep >= 0 ? rest.slice(sep + 1) : '').trim() || username;
  if (!username) return null;
  return { username, displayName, clock: latest.clock, byUserid: latest.userid };
}

/** "7.0.3" → [7, 0]; unparseable → [0, 0]. */
export function parseVersion(version: string | null | undefined): [number, number] {
  const m = /^(\d+)(?:\.(\d+))?/.exec((version ?? '').trim());
  if (!m) return [0, 0];
  return [Number(m[1]), Number(m[2] ?? '0')];
}

function atLeast(version: string | null, major: number, minor: number): boolean {
  const [maj, min] = parseVersion(version);
  return maj > major || (maj === major && min >= minor);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface MaintenanceCreateResult {
  maintenanceids: string[];
}

export function createClient(options: ZabbixClientOptions): ZabbixClient {
  const server = normalizeServerUrl(options.server);
  const endpoint = `${server}${API_PATH}`;
  const transport = options.transport;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));

  let sessionid: string | null = options.sessionid ?? null;
  let version: string | null = options.version ?? null;
  let versionPromise: Promise<string> | null = null;
  let nextId = 1;

  const useBearer = (): boolean => atLeast(version, 7, 0);
  const useSelectHostGroups = (): boolean => atLeast(version, 6, 2);
  /** event.get: 7.0 renamed `select_acknowledges` to `selectAcknowledges`; 7.2 dropped the old name. */
  const useSelectAcknowledges = (): boolean => atLeast(version, 7, 0);
  /** Manual suppression (event.acknowledge actions 32/64 + suppress_until) landed in 6.2. */
  const manualSuppressSupported = (): boolean => version !== null && atLeast(version, 6, 2);

  async function rpc<T>(method: string, params: unknown, withAuth: boolean): Promise<T> {
    if (withAuth && version === null) await apiVersion();

    const body: ZbxRpcRequest = { jsonrpc: '2.0', method, params, id: nextId++ };
    const headers: Record<string, string> = { 'Content-Type': 'application/json-rpc' };

    if (withAuth) {
      if (!sessionid) {
        throw new ZabbixApiError(method, {
          code: -32602,
          message: 'Not authorised.',
          data: 'No session - sign in first.',
        });
      }
      if (useBearer()) headers.Authorization = `Bearer ${sessionid}`;
      else body.auth = sessionid;
    }

    const res = await transport.post(endpoint, body, headers);
    const json = res.json;
    if (!isRecord(json)) {
      throw new ZabbixTransportError(
        `Unexpected response from ${method} (HTTP ${res.status})`,
        res.status,
      );
    }
    const rpcResponse = json as unknown as ZbxRpcResponse<T>;
    if (rpcResponse.error) throw new ZabbixApiError(method, rpcResponse.error);
    if (res.status >= 400) {
      throw new ZabbixTransportError(`${method}: HTTP ${res.status}`, res.status);
    }
    if (!('result' in rpcResponse)) {
      throw new ZabbixTransportError(`${method}: response has no result`, res.status);
    }
    return rpcResponse.result as T;
  }

  async function apiVersion(): Promise<string> {
    if (version) return version;
    if (!versionPromise) {
      versionPromise = rpc<string>('apiinfo.version', [], false)
        .then((v) => {
          version = String(v);
          return version;
        })
        .finally(() => {
          versionPromise = null;
        });
    }
    return versionPromise;
  }

  async function ack(eventids: string[], action: number, extra: Record<string, unknown> = {}) {
    await rpc('event.acknowledge', { eventids, action, ...extra }, true);
  }

  /**
   * Second source for the problem → host mapping.
   *
   * `problem.get` carries no host, so the only join is `trigger.get` +
   * `selectHosts`. When that answers HTTP 200 with no `hosts` (a deleted
   * trigger, a permission gap, a proxy that mangled the body, or a server that
   * simply ignored `selectHosts` - Zabbix's legacy `.get` methods drop options
   * they do not recognise) every affected problem would otherwise be stranded
   * with no host at all, silently.
   *
   * `event.get` expands the same hosts for the same event ids, so ask it once
   * for the stranded problems only. Never a request per problem: one extra
   * call, and none at all on a healthy poll.
   */
  async function recoverHostsFromEvents(problems: Problem[]): Promise<Problem[]> {
    const stranded = problems.filter((p) => p.hosts.length === 0);
    if (stranded.length === 0) return problems;
    const eventids = stranded.slice(0, MAX_HOST_RECOVERY_EVENTS).map((p) => p.eventid);
    let rows: ZbxEvent[];
    try {
      rows = await rpc<ZbxEvent[]>(
        'event.get',
        { eventids, output: ['eventid'], selectHosts: ['hostid', 'host', 'name'] },
        true,
      );
    } catch {
      // The fallback is a repair, not a dependency: a poll that already has
      // problems must not go offline because the second opinion failed. The
      // roll-up surfaces what stayed unmatched.
      return problems;
    }
    const hostsByEvent = new Map<string, ProblemHostRef[]>();
    for (const row of rows) {
      const hosts = (row.hosts ?? []).map((h) => ({
        hostid: h.hostid,
        host: h.host,
        name: h.name,
      }));
      if (hosts.length > 0) hostsByEvent.set(row.eventid, hosts);
    }
    if (hostsByEvent.size === 0) return problems;
    return problems.map((p) => {
      const hosts = p.hosts.length === 0 ? hostsByEvent.get(p.eventid) : undefined;
      return hosts ? { ...p, hosts } : p;
    });
  }

  /** Manual suppression needs Zabbix >= 6.2; learn the version first, then refuse loudly. */
  async function requireManualSuppress(what: 'suppress' | 'unsuppress'): Promise<void> {
    if (version === null) await apiVersion();
    if (manualSuppressSupported()) return;
    // -32500 (application error), never -32602: -32602 reads as "session expired".
    throw new ZabbixApiError('event.acknowledge', {
      code: -32500,
      message: `Cannot ${what} a problem.`,
      data: `Manual suppression requires Zabbix 6.2 or newer (this server reports ${version ?? 'an unknown version'}).`,
    });
  }

  const client: ZabbixClient = {
    get server() {
      return server;
    },
    get version() {
      return version;
    },
    get sessionid() {
      return sessionid;
    },
    get capabilities() {
      return { manualSuppress: manualSuppressSupported() };
    },

    apiVersion,

    async login(username, password): Promise<Session> {
      const v = await apiVersion();
      const result = await rpc<ZbxLoginResult>(
        'user.login',
        { username, password, userData: true },
        false,
      );
      sessionid = result.sessionid;
      return normalizeSession(result, server, v);
    },

    async resume(id): Promise<Session | null> {
      const v = await apiVersion();
      try {
        const result = await rpc<ZbxLoginResult>(
          'user.checkAuthentication',
          { sessionid: id },
          false,
        );
        sessionid = result.sessionid || id;
        return normalizeSession({ ...result, sessionid }, server, v);
      } catch (e) {
        if (e instanceof ZabbixApiError && e.isNotAuthorised) {
          if (sessionid === id) sessionid = null;
          return null;
        }
        throw e;
      }
    },

    async logout(): Promise<void> {
      if (!sessionid) return;
      try {
        await rpc('user.logout', [], true);
      } catch (e) {
        // An already-dead session is as good as logged out.
        if (!(e instanceof ZabbixApiError && e.isNotAuthorised)) throw e;
      } finally {
        sessionid = null;
      }
    },

    async getHostGroups(): Promise<HostGroup[]> {
      const groups = await rpc<ZbxHostGroup[]>(
        'hostgroup.get',
        { output: ['groupid', 'name'], with_hosts: true },
        true,
      );
      return groups.map((g) => ({ groupid: g.groupid, name: g.name }));
    },

    async getProblems(): Promise<Problem[]> {
      const raw = await rpc<ZbxProblem[]>(
        'problem.get',
        {
          output: 'extend',
          selectTags: 'extend',
          selectAcknowledges: 'extend',
          selectSuppressionData: 'extend',
          recent: false,
          sortfield: ['eventid'],
          sortorder: 'DESC',
        },
        true,
      );
      const problems = raw.filter((p) => p.source === '0' && p.object === '0');
      if (problems.length === 0) return [];
      const triggerids = [...new Set(problems.map((p) => p.objectid))];
      const triggers = await rpc<ZbxTrigger[]>(
        'trigger.get',
        {
          triggerids,
          selectHosts: ['hostid', 'host', 'name'],
          expandDescription: true,
          output: ['triggerid', 'description', 'manual_close', 'priority', 'status', 'url'],
        },
        true,
      );
      const byId = new Map(triggers.map((t) => [t.triggerid, t]));
      // Disabling a trigger takes its problems out of Monitoring → Problems,
      // but `problem.get` keeps returning them, so the app has to apply the
      // same rule. Same shape as the disabled-host rule in the mobile model:
      // act only on a trigger the server actually described as disabled.
      //
      // A trigger id `trigger.get` did not answer for is left alone. That is a
      // deleted trigger or a join that failed, and the problem still needs to
      // reach the unknown bucket rather than disappear.
      const live = problems.filter((p) => byId.get(p.objectid)?.status !== '1');
      return recoverHostsFromEvents(live.map((p) => normalizeProblem(p, byId.get(p.objectid))));
    },

    async getHosts(): Promise<Host[]> {
      await apiVersion();
      const groupSelect = useSelectHostGroups() ? 'selectHostGroups' : 'selectGroups';
      const hosts = await rpc<ZbxHost[]>(
        'host.get',
        {
          output: [
            'hostid',
            'host',
            'name',
            'status',
            'maintenance_status',
            'maintenanceid',
            'maintenance_from',
          ],
          [groupSelect]: ['groupid', 'name'],
          selectParentTemplates: ['name'],
          selectInterfaces: ['ip', 'dns', 'type', 'main', 'useip'],
          // Deliberately unfiltered by status. Asking only for monitored hosts
          // made a disabled host indistinguishable from one the join could not
          // resolve, and the two need opposite treatment: a disabled host's
          // problems are hidden to match Zabbix, an unresolvable one's are
          // surfaced. `Host.enabled` carries the distinction to the model.
        },
        true,
      );
      return hosts.map(normalizeHost);
    },

    async getItems(hostid): Promise<Item[]> {
      const items = await rpc<ZbxItem[]>(
        'item.get',
        {
          hostids: [hostid],
          output: [
            'itemid',
            'hostid',
            'name',
            'key_',
            'lastvalue',
            'lastclock',
            'units',
            'value_type',
          ],
          selectTags: 'extend',
          monitored: true,
          sortfield: 'name',
        },
        true,
      );
      return items.map(normalizeItem);
    },

    async getHistory(item, from, to, limit = 200): Promise<HistoryPoint[]> {
      const params: Record<string, unknown> = {
        itemids: [item.itemid],
        history: item.valueType,
        time_from: from,
        output: 'extend',
        sortfield: 'clock',
        sortorder: 'ASC',
        limit,
      };
      if (to !== undefined) params.time_till = to;
      const rows = await rpc<ZbxHistoryPoint[]>('history.get', params, true);
      const points: HistoryPoint[] = [];
      for (const r of rows) {
        const value = Number(r.value);
        if (!Number.isFinite(value)) continue;
        points.push({ clock: toNumber(r.clock, 0), value });
      }
      return points;
    },

    async getTrends(item, from, to): Promise<TrendPoint[]> {
      const params: Record<string, unknown> = {
        itemids: [item.itemid],
        time_from: from,
        output: ['itemid', 'clock', 'num', 'value_min', 'value_avg', 'value_max'],
      };
      if (to !== undefined) params.time_till = to;
      const rows = await rpc<ZbxTrend[]>('trend.get', params, true);
      return rows.map(normalizeTrend);
    },

    async getEvents(from, to): Promise<TimelineEvent[]> {
      await apiVersion();
      // 7.0 renamed select_acknowledges → selectAcknowledges; 7.2 removed the old spelling.
      const ackSelect = useSelectAcknowledges() ? 'selectAcknowledges' : 'select_acknowledges';
      const params: Record<string, unknown> = {
        source: 0,
        object: 0,
        time_from: from,
        output: 'extend',
        selectHosts: ['hostid', 'host', 'name'],
        [ackSelect]: 'extend',
        sortfield: ['clock'],
        sortorder: 'DESC',
        limit: 500,
      };
      if (to !== undefined) params.time_till = to;
      const rows = await rpc<ZbxEvent[]>('event.get', params, true);
      return linkRecoveryEvents(rows, rows.map(normalizeEvent));
    },

    /**
     * Fetch specific events by id, resolved ones included.
     *
     * `problem.get` only ever returns OPEN problems, so once Zabbix resolves a
     * problem its eventid vanishes from every list the app holds - which is
     * why tapping a "resolved" push used to land on a dead end. `event.get`
     * still has it.
     *
     * Follows `r_eventid` with a second call so a resolved problem comes back
     * WITH its recovery event, and therefore with the time it resolved. That
     * second row is what lets `linkRecoveryEvents` set `problemEventid`, so the
     * result has exactly the shape `getEvents` produces and the same view code
     * works for both. Without it a caller would know the problem ended but not
     * when.
     */
    async getEventsByIds(eventids: string[]): Promise<TimelineEvent[]> {
      if (eventids.length === 0) return [];
      await apiVersion();
      // 7.0 renamed select_acknowledges → selectAcknowledges; 7.2 removed the old spelling.
      const ackSelect = useSelectAcknowledges() ? 'selectAcknowledges' : 'select_acknowledges';
      const fetch = (ids: string[]): Promise<ZbxEvent[]> =>
        rpc<ZbxEvent[]>(
          'event.get',
          {
            eventids: ids,
            output: 'extend',
            selectHosts: ['hostid', 'host', 'name'],
            [ackSelect]: 'extend',
          },
          true,
        );
      const asked = await fetch(eventids);
      const recoveryIds = asked
        .map((e) => e.r_eventid)
        .filter((id): id is string => typeof id === 'string' && id !== '' && id !== '0');
      const recoveries = recoveryIds.length > 0 ? await fetch(recoveryIds) : [];
      const raw = [...asked, ...recoveries];
      return linkRecoveryEvents(raw, raw.map(normalizeEvent));
    },

    async getUsers(): Promise<User[]> {
      const users = await rpc<ZbxUser[]>(
        'user.get',
        { output: ['userid', 'username', 'name', 'surname'] },
        true,
      );
      return users.map(normalizeUser);
    },

    async getMaintenances(maintenanceids): Promise<Maintenance[]> {
      // No ids means nothing to look up - and maintenance.get without a filter
      // would answer with every window on the server.
      if (maintenanceids.length === 0) return [];
      const rows = await rpc<ZbxMaintenance[]>(
        'maintenance.get',
        {
          maintenanceids,
          output: ['maintenanceid', 'name', 'active_since', 'active_till'],
        },
        true,
      );
      return rows.map(normalizeMaintenance);
    },

    async acknowledge(eventids, message): Promise<void> {
      const withMessage = message !== undefined && message.trim() !== '';
      const action = ZBX_ACK_ACTION.ACKNOWLEDGE | (withMessage ? ZBX_ACK_ACTION.MESSAGE : 0);
      await ack(eventids, action, withMessage ? { message } : {});
    },

    async unacknowledge(eventids): Promise<void> {
      await ack(eventids, ZBX_ACK_ACTION.UNACKNOWLEDGE);
    },

    async addMessage(eventids, message): Promise<void> {
      await ack(eventids, ZBX_ACK_ACTION.MESSAGE, { message });
    },

    async changeSeverity(eventids, severity: Severity): Promise<void> {
      await ack(eventids, ZBX_ACK_ACTION.CHANGE_SEVERITY, { severity });
    },

    async suppress(eventids, until): Promise<void> {
      await requireManualSuppress('suppress');
      await ack(eventids, ZBX_ACK_ACTION.SUPPRESS, { suppress_until: until });
    },

    async unsuppress(eventids): Promise<void> {
      await requireManualSuppress('unsuppress');
      await ack(eventids, ZBX_ACK_ACTION.UNSUPPRESS);
    },

    async close(eventids, message): Promise<void> {
      const withMessage = message !== undefined && message.trim() !== '';
      const action = ZBX_ACK_ACTION.CLOSE | (withMessage ? ZBX_ACK_ACTION.MESSAGE : 0);
      await ack(eventids, action, withMessage ? { message } : {});
    },

    async assign(eventids, user): Promise<void> {
      const message = `${ASSIGN_PREFIX}${user.username}${ASSIGN_SEPARATOR}${user.displayName}`;
      await ack(eventids, ZBX_ACK_ACTION.MESSAGE, { message });
    },

    async createMaintenance(host, req: MaintenanceRequest): Promise<Maintenance> {
      const name = `Allclear · ${host.name} · ${req.actor}`.slice(0, MAINTENANCE_NAME_MAX);
      // Zabbix caps a one-time period at 999d 23:59; keep active_till in step with it.
      const period = Math.min(
        Math.max(req.till - req.since, MIN_PERIOD_SECONDS),
        MAX_PERIOD_SECONDS,
      );
      const activeTill = req.since + period;
      const result = await rpc<MaintenanceCreateResult>(
        'maintenance.create',
        {
          name,
          active_since: req.since,
          active_till: activeTill,
          maintenance_type: 0,
          hosts: [{ hostid: host.hostid }],
          timeperiods: [{ timeperiod_type: 0, start_date: req.since, period }],
        },
        true,
      );
      const maintenanceid = result.maintenanceids?.[0];
      if (!maintenanceid) {
        throw new ZabbixTransportError('maintenance.create returned no maintenanceid');
      }
      return { maintenanceid, name, activeSince: req.since, activeTill };
    },

    async endMaintenance(maintenanceid, hostids): Promise<void> {
      // maintenance.update replaces the host/group list, and rejects an empty one,
      // so the current hosts have to be sent back with the new active_till.
      await rpc(
        'maintenance.update',
        {
          maintenanceid,
          active_till: now(),
          hosts: hostids.map((hostid) => ({ hostid })),
        },
        true,
      );
    },

    links: {
      problem(p) {
        return `${server}/tr_events.php?triggerid=${encodeURIComponent(p.triggerid)}&eventid=${encodeURIComponent(p.eventid)}`;
      },
      host(h) {
        return `${server}/zabbix.php?action=host.view&filter_set=1&filter_name=${encodeURIComponent(h.host)}`;
      },
      latestData(h) {
        return `${server}/zabbix.php?action=latest.view&filter_set=1&hostids[]=${encodeURIComponent(h.hostid)}`;
      },
    },
  };

  return client;
}
