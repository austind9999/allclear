/**
 * Hand-written ZabbixClient for store tests. Every method is a vi.fn so tests
 * can assert calls or make one call fail; writes mutate the fake's own data
 * the way Zabbix would, so the re-fetch after a write confirms the optimistic
 * patch instead of undoing it. All sample data is invented.
 */
import { vi } from 'vitest';
import { ASSIGN_PREFIX, ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import type {
  Host,
  HostGroup,
  Item,
  Maintenance,
  Problem,
  Session,
  User,
  ZabbixClient,
} from '@allclear/zabbix-client';

export const NOW = 1_757_000_000;

export const SESSION: Session = {
  server: 'https://zabbix.example.com',
  sessionid: 'sess-1',
  userid: '7',
  username: 'ada',
  name: 'Ada',
  surname: 'Dawson',
  displayName: 'Ada Dawson',
  roleid: '3',
  type: 3,
  apiVersion: '7.0.9',
};

export const GROUPS: HostGroup[] = [
  { groupid: '1', name: 'KXYZ' },
  { groupid: '2', name: 'Network' },
  { groupid: '3', name: 'UPS' },
];

export const USERS: User[] = [
  { userid: '7', username: 'ada', name: 'Ada', surname: 'Dawson', displayName: 'Ada Dawson' },
  { userid: '8', username: 'ben', name: 'Ben', surname: 'Ortiz', displayName: 'Ben Ortiz' },
];

export function host(
  hostid: string,
  name: string,
  group: HostGroup,
  template: string,
  extra: Partial<Host> = {},
): Host {
  return {
    hostid,
    host: name,
    name,
    enabled: true,
    inMaintenance: false,
    maintenanceid: null,
    maintenanceFrom: null,
    groups: [group],
    templates: [template],
    interfaces: [{ ip: '192.0.2.10', dns: '', kind: 'snmp', main: true }],
    ...extra,
  };
}

export function problem(
  eventid: string,
  h: Host,
  name: string,
  severity: Problem['severity'],
  extra: Partial<Problem> = {},
): Problem {
  return {
    eventid,
    triggerid: `t${eventid}`,
    name,
    severity,
    clock: NOW - 600,
    acknowledged: false,
    suppressed: false,
    suppressions: [],
    opdata: '',
    tags: [],
    acknowledges: [],
    hosts: [{ hostid: h.hostid, host: h.host, name: h.name }],
    manualClose: true,
    triggerDescription: name,
    triggerUrl: null,
    ...extra,
  };
}

export function sampleHosts(): Host[] {
  return [
    host('h1', 'kxyz-tx-01', GROUPS[0]!, 'Transmitter by SNMP'),
    host('h2', 'core-sw-01', GROUPS[1]!, 'Cisco IOS by SNMP'),
    host('h3', 'ups-studio-a', GROUPS[2]!, 'APC UPS by SNMP'),
  ];
}

export function sampleProblems(hosts: Host[]): Problem[] {
  return [
    problem('e1', hosts[0]!, 'Forward power low', 5),
    problem('e2', hosts[1]!, 'High CPU utilisation', 2),
    problem('e3', hosts[2]!, 'On battery', 3, { acknowledged: true }),
  ];
}

export interface FakeClientOptions {
  session?: Session;
  groups?: HostGroup[];
  hosts?: Host[];
  problems?: Problem[];
  users?: User[];
  items?: Item[];
  /** maintenance windows maintenance.get answers with, by maintenanceid */
  maintenances?: Maintenance[];
  /** what resume() answers (default: the session) */
  resume?: Session | null;
  /** server capabilities; defaults to a 6.2+ server (manual suppression available) */
  capabilities?: { manualSuppress: boolean };
}

export interface FakeClient extends ZabbixClient {
  /** the mutable data the reads answer from */
  data: {
    hosts: Host[];
    problems: Problem[];
    groups: HostGroup[];
    users: User[];
    items: Item[];
    maintenances: Maintenance[];
  };
  apiVersion: ReturnType<typeof vi.fn<ZabbixClient['apiVersion']>>;
  login: ReturnType<typeof vi.fn<ZabbixClient['login']>>;
  resume: ReturnType<typeof vi.fn<ZabbixClient['resume']>>;
  logout: ReturnType<typeof vi.fn<ZabbixClient['logout']>>;
  getHostGroups: ReturnType<typeof vi.fn<ZabbixClient['getHostGroups']>>;
  getProblems: ReturnType<typeof vi.fn<ZabbixClient['getProblems']>>;
  getHosts: ReturnType<typeof vi.fn<ZabbixClient['getHosts']>>;
  getItems: ReturnType<typeof vi.fn<ZabbixClient['getItems']>>;
  getHistory: ReturnType<typeof vi.fn<ZabbixClient['getHistory']>>;
  getTrends: ReturnType<typeof vi.fn<ZabbixClient['getTrends']>>;
  getEvents: ReturnType<typeof vi.fn<ZabbixClient['getEvents']>>;
  getEventsByIds: ReturnType<typeof vi.fn<ZabbixClient['getEventsByIds']>>;
  getUsers: ReturnType<typeof vi.fn<ZabbixClient['getUsers']>>;
  getMaintenances: ReturnType<typeof vi.fn<ZabbixClient['getMaintenances']>>;
  acknowledge: ReturnType<typeof vi.fn<ZabbixClient['acknowledge']>>;
  unacknowledge: ReturnType<typeof vi.fn<ZabbixClient['unacknowledge']>>;
  addMessage: ReturnType<typeof vi.fn<ZabbixClient['addMessage']>>;
  changeSeverity: ReturnType<typeof vi.fn<ZabbixClient['changeSeverity']>>;
  suppress: ReturnType<typeof vi.fn<ZabbixClient['suppress']>>;
  unsuppress: ReturnType<typeof vi.fn<ZabbixClient['unsuppress']>>;
  close: ReturnType<typeof vi.fn<ZabbixClient['close']>>;
  assign: ReturnType<typeof vi.fn<ZabbixClient['assign']>>;
  createMaintenance: ReturnType<typeof vi.fn<ZabbixClient['createMaintenance']>>;
  endMaintenance: ReturnType<typeof vi.fn<ZabbixClient['endMaintenance']>>;
}

export function fakeClient(o: FakeClientOptions = {}): FakeClient {
  const session = o.session ?? SESSION;
  const hosts = o.hosts ?? sampleHosts();
  const data = {
    hosts,
    problems: o.problems ?? sampleProblems(hosts),
    groups: o.groups ?? GROUPS,
    users: o.users ?? USERS,
    items: o.items ?? [],
    maintenances: o.maintenances ?? [],
  };
  let sessionid: string | null = null;
  let ackSeq = 100;

  const patch = (eventids: string[], fn: (p: Problem) => Problem): void => {
    data.problems = data.problems.map((p) => (eventids.includes(p.eventid) ? fn(p) : p));
  };
  const ack = (action: number, message = ''): Problem['acknowledges'][number] => ({
    id: String(++ackSeq),
    userid: session.userid,
    username: session.username,
    displayName: session.displayName,
    clock: NOW,
    message,
    action,
    oldSeverity: null,
    newSeverity: null,
    suppressUntil: null,
  });

  const client: FakeClient = {
    data,
    server: session.server,
    capabilities: o.capabilities ?? { manualSuppress: true },
    get version() {
      return session.apiVersion;
    },
    get sessionid() {
      return sessionid;
    },
    apiVersion: vi.fn(async () => session.apiVersion),
    login: vi.fn(async () => {
      sessionid = session.sessionid;
      return session;
    }),
    resume: vi.fn(async () => {
      const r = o.resume === undefined ? session : o.resume;
      sessionid = r ? r.sessionid : null;
      return r;
    }),
    logout: vi.fn(async () => {
      sessionid = null;
    }),
    getHostGroups: vi.fn(async () => data.groups),
    getProblems: vi.fn(async () => data.problems.map((p) => ({ ...p }))),
    getHosts: vi.fn(async () => data.hosts.map((h) => ({ ...h }))),
    getItems: vi.fn(async () => data.items),
    getHistory: vi.fn(async () => []),
    getTrends: vi.fn(async () => []),
    getEvents: vi.fn(async () => []),
    getEventsByIds: vi.fn(async () => []),
    getUsers: vi.fn(async () => data.users),
    getMaintenances: vi.fn(async (ids: string[]) =>
      ids.length === 0 ? [] : data.maintenances.filter((m) => ids.includes(m.maintenanceid)),
    ),
    acknowledge: vi.fn(async (ids: string[]) => {
      patch(ids, (p) => ({
        ...p,
        acknowledged: true,
        acknowledges: [...p.acknowledges, ack(ZBX_ACK_ACTION.ACKNOWLEDGE)],
      }));
    }),
    unacknowledge: vi.fn(async (ids: string[]) => {
      patch(ids, (p) => ({ ...p, acknowledged: false }));
    }),
    addMessage: vi.fn(async (ids: string[], message: string) => {
      patch(ids, (p) => ({
        ...p,
        acknowledges: [...p.acknowledges, ack(ZBX_ACK_ACTION.MESSAGE, message)],
      }));
    }),
    changeSeverity: vi.fn(async (ids: string[], severity) => {
      patch(ids, (p) => ({ ...p, severity }));
    }),
    suppress: vi.fn(async (ids: string[], until: number) => {
      patch(ids, (p) => ({
        ...p,
        suppressed: true,
        suppressions: [{ maintenanceid: null, until: until === 0 ? null : until }],
      }));
    }),
    unsuppress: vi.fn(async (ids: string[]) => {
      patch(ids, (p) => ({ ...p, suppressed: false, suppressions: [] }));
    }),
    close: vi.fn(async (ids: string[]) => {
      data.problems = data.problems.filter((p) => !ids.includes(p.eventid));
    }),
    assign: vi.fn(async (ids: string[], user) => {
      patch(ids, (p) => ({
        ...p,
        acknowledges: [
          ...p.acknowledges,
          ack(ZBX_ACK_ACTION.MESSAGE, `${ASSIGN_PREFIX}${user.username} — ${user.displayName}`),
        ],
      }));
    }),
    createMaintenance: vi.fn(async (h, req): Promise<Maintenance> => {
      const m: Maintenance = {
        maintenanceid: 'm1',
        name: `Allclear · ${h.name} · ${req.actor}`,
        activeSince: req.since,
        activeTill: req.till,
      };
      data.maintenances = [
        ...data.maintenances.filter((x) => x.maintenanceid !== m.maintenanceid),
        m,
      ];
      data.hosts = data.hosts.map((x) =>
        x.hostid === h.hostid
          ? {
              ...x,
              inMaintenance: true,
              maintenanceid: m.maintenanceid,
              maintenanceFrom: req.since,
            }
          : x,
      );
      return m;
    }),
    // maintenance.update replaces the host list, so Zabbix needs it on every update.
    endMaintenance: vi.fn(async (maintenanceid: string, hostids: string[]) => {
      data.hosts = data.hosts.map((x) =>
        x.maintenanceid === maintenanceid && hostids.includes(x.hostid)
          ? { ...x, inMaintenance: false, maintenanceid: null, maintenanceFrom: null }
          : x,
      );
    }),
    links: {
      problem: (p) =>
        `${session.server}/tr_events.php?triggerid=${p.triggerid}&eventid=${p.eventid}`,
      host: (h) =>
        `${session.server}/zabbix.php?action=host.view&filter_set=1&filter_name=${encodeURIComponent(h.host)}`,
      latestData: (h) => `${session.server}/zabbix.php?action=latest.view&hostids[]=${h.hostid}`,
    },
  };
  return client;
}
