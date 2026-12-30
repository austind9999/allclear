import { describe, expect, it } from 'vitest';
import { createClient, normalizeServerUrl, parseAssignee, parseVersion } from '../src/client';
import type { Acknowledge, ZbxHost, ZbxProblem, ZbxTrigger } from '../src/types';
import {
  ASSIGN_PREFIX,
  FAR_FUTURE_SECONDS,
  MAX_PERIOD_SECONDS,
  MIN_PERIOD_SECONDS,
  ZBX_ACK_ACTION,
  ZabbixApiError,
  ZabbixTransportError,
} from '../src/types';
import { createMockTransport, NOT_AUTHORISED } from './helpers/mockTransport';

const SERVER = 'https://zabbix.example.com';

async function loggedIn(version = '7.0.9', extra: Parameters<typeof createMockTransport>[0] = {}) {
  const transport = createMockTransport({ version, ...extra });
  const client = createClient({ server: SERVER, transport, now: () => 1_800_000_000 });
  await client.login('ada', 'secret');
  return { transport, client };
}

describe('normalizeServerUrl', () => {
  it('adds https:// when there is no scheme', () => {
    expect(normalizeServerUrl('zabbix.example.com')).toBe('https://zabbix.example.com');
    expect(normalizeServerUrl('  zabbix.example.com/zabbix/ ')).toBe(
      'https://zabbix.example.com/zabbix',
    );
  });
  it('strips trailing slashes and /api_jsonrpc.php, keeps sub-paths and ports', () => {
    expect(normalizeServerUrl('https://z.example.com/zabbix/')).toBe(
      'https://z.example.com/zabbix',
    );
    expect(normalizeServerUrl('http://10.0.0.5/api_jsonrpc.php')).toBe('http://10.0.0.5');
    expect(normalizeServerUrl('HTTP://Z.Example.com:8080/zabbix/api_jsonrpc.php/')).toBe(
      'http://z.example.com:8080/zabbix',
    );
    expect(normalizeServerUrl('https://z.example.com///')).toBe('https://z.example.com');
  });
  it('throws on garbage and non-http schemes', () => {
    expect(() => normalizeServerUrl('')).toThrow();
    expect(() => normalizeServerUrl('   ')).toThrow();
    expect(() => normalizeServerUrl('ftp://zabbix.example.com')).toThrow(/scheme/);
    expect(() => normalizeServerUrl('not a url')).toThrow();
    expect(() => normalizeServerUrl('https://')).toThrow();
  });
});

describe('parseVersion', () => {
  it('parses major.minor', () => {
    expect(parseVersion('7.0.9')).toEqual([7, 0]);
    expect(parseVersion('6.0.30')).toEqual([6, 0]);
    expect(parseVersion('7.2')).toEqual([7, 2]);
    expect(parseVersion('7.4.0rc1')).toEqual([7, 4]);
    expect(parseVersion('')).toEqual([0, 0]);
    expect(parseVersion(null)).toEqual([0, 0]);
  });
});

describe('parseAssignee', () => {
  const ack = (over: Partial<Acknowledge>): Acknowledge => ({
    id: '1',
    userid: '1',
    username: 'ada',
    displayName: 'Ada Dawson',
    clock: 100,
    message: '',
    action: 4,
    oldSeverity: null,
    newSeverity: null,
    suppressUntil: null,
    ...over,
  });

  it('returns null when nobody has been assigned', () => {
    expect(parseAssignee([])).toBeNull();
    expect(parseAssignee([ack({ message: 'looking into it' })])).toBeNull();
    expect(parseAssignee([ack({ message: `${ASSIGN_PREFIX}   ` })])).toBeNull();
  });

  it('parses username and display name; the latest assignment wins', () => {
    const acks = [
      ack({ id: '1', clock: 100, message: `${ASSIGN_PREFIX}ben — Ben Ortiz`, userid: '1' }),
      ack({ id: '2', clock: 300, message: `${ASSIGN_PREFIX}chidi — Chidi Okoro`, userid: '4' }),
      ack({ id: '3', clock: 200, message: 'unrelated note' }),
    ];
    expect(parseAssignee(acks)).toEqual({
      username: 'chidi',
      displayName: 'Chidi Okoro',
      clock: 300,
      byUserid: '4',
    });
    // order in the array does not matter, clock does
    expect(parseAssignee([...acks].reverse())).toEqual({
      username: 'chidi',
      displayName: 'Chidi Okoro',
      clock: 300,
      byUserid: '4',
    });
  });

  it('same clock: the later entry wins; missing display name falls back to the username', () => {
    const acks = [
      ack({ id: '1', clock: 100, message: `${ASSIGN_PREFIX}ben — Ben Ortiz` }),
      ack({ id: '2', clock: 100, message: `${ASSIGN_PREFIX}dana` }),
    ];
    expect(parseAssignee(acks)).toMatchObject({ username: 'dana', displayName: 'dana' });
  });
});

describe('auth strategy', () => {
  it('7.x: Bearer header, no body auth; apiinfo.version and user.login carry no auth', async () => {
    const { transport, client } = await loggedIn('7.0.9');
    await client.getHostGroups();

    const version = transport.only('apiinfo.version');
    expect(version.headers.Authorization).toBeUndefined();
    expect(version.body.auth).toBeUndefined();
    expect(version.body.params).toEqual([]);

    const login = transport.only('user.login');
    expect(login.headers.Authorization).toBeUndefined();
    expect(login.body.auth).toBeUndefined();
    expect(login.body.params).toEqual({ username: 'ada', password: 'secret', userData: true });

    const groups = transport.only('hostgroup.get');
    expect(groups.headers.Authorization).toBe('Bearer sess-123');
    expect(groups.body.auth).toBeUndefined();
    expect(groups.headers['Content-Type']).toBe('application/json-rpc');
    expect(groups.url).toBe(`${SERVER}/api_jsonrpc.php`);
    expect(client.version).toBe('7.0.9');
    expect(client.sessionid).toBe('sess-123');
  });

  it('7.2+: still Bearer', async () => {
    const { transport, client } = await loggedIn('7.2.3');
    await client.getUsers();
    expect(transport.only('user.get').headers.Authorization).toBe('Bearer sess-123');
    expect(transport.only('user.get').body.auth).toBeUndefined();
  });

  it('6.0: auth in the body, no header', async () => {
    const { transport, client } = await loggedIn('6.0.30');
    await client.getHostGroups();
    const groups = transport.only('hostgroup.get');
    expect(groups.body.auth).toBe('sess-123');
    expect(groups.headers.Authorization).toBeUndefined();
  });

  it('request ids increment, jsonrpc 2.0', async () => {
    const { transport } = await loggedIn();
    expect(transport.calls.map((c) => c.body.id)).toEqual([1, 2]);
    expect(transport.calls.every((c) => c.body.jsonrpc === '2.0')).toBe(true);
  });

  it('skips apiinfo.version when the version is given, resolves it once otherwise', async () => {
    const transport = createMockTransport({ version: '7.0.9', results: { 'hostgroup.get': [] } });
    const client = createClient({
      server: SERVER,
      transport,
      version: '6.0.30',
      sessionid: 'kept',
    });
    await client.getHostGroups();
    expect(transport.of('apiinfo.version')).toHaveLength(0);
    expect(transport.only('hostgroup.get').body.auth).toBe('kept');

    const t2 = createMockTransport({
      version: '7.0.9',
      results: { 'hostgroup.get': [], 'user.get': [] },
    });
    const c2 = createClient({ server: SERVER, transport: t2, sessionid: 'kept' });
    await Promise.all([c2.getHostGroups(), c2.getUsers()]);
    expect(t2.of('apiinfo.version')).toHaveLength(1);
  });

  it('calling an authenticated method without a session throws a not-authorised ZabbixApiError', async () => {
    const transport = createMockTransport();
    const client = createClient({ server: SERVER, transport });
    const err = await client.getHostGroups().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixApiError);
    expect((err as ZabbixApiError).isNotAuthorised).toBe(true);
    expect(transport.of('hostgroup.get')).toHaveLength(0);
  });

  it('JSON-RPC errors become ZabbixApiError with isNotAuthorised detection', async () => {
    const { client } = await loggedIn('7.0.9', { errors: { 'hostgroup.get': NOT_AUTHORISED } });
    const err = await client.getHostGroups().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixApiError);
    const api = err as ZabbixApiError;
    expect(api.method).toBe('hostgroup.get');
    expect(api.code).toBe(-32602);
    expect(api.isNotAuthorised).toBe(true);
    expect(api.message).toContain('re-login');
  });

  it('non-JSON responses become ZabbixTransportError', async () => {
    const transport = createMockTransport();
    transport.post = async () => ({ status: 502, json: '<html>bad gateway</html>' });
    const client = createClient({ server: SERVER, transport });
    const err = await client.apiVersion().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixTransportError);
    expect((err as ZabbixTransportError).status).toBe(502);
  });

  it('resume: session data on success, null on not-authorised, rethrows transport errors', async () => {
    const ok = createMockTransport();
    const c1 = createClient({ server: SERVER, transport: ok });
    const s = await c1.resume('sess-123');
    expect(s?.displayName).toBe('Ada Dawson');
    expect(s?.type).toBe(2);
    expect(c1.sessionid).toBe('sess-123');
    const check = ok.only('user.checkAuthentication');
    expect(check.body.params).toEqual({ sessionid: 'sess-123' });
    expect(check.headers.Authorization).toBeUndefined();
    expect(check.body.auth).toBeUndefined();

    const dead = createMockTransport({ errors: { 'user.checkAuthentication': NOT_AUTHORISED } });
    const c2 = createClient({ server: SERVER, transport: dead, sessionid: 'old' });
    expect(await c2.resume('old')).toBeNull();
    expect(c2.sessionid).toBeNull();

    const offline = createMockTransport({
      throws: { 'user.checkAuthentication': new ZabbixTransportError('offline') },
    });
    const c3 = createClient({ server: SERVER, transport: offline });
    await expect(c3.resume('x')).rejects.toBeInstanceOf(ZabbixTransportError);
  });

  it('logout calls user.logout with auth and clears the session', async () => {
    const { transport, client } = await loggedIn('6.0.30');
    await client.logout();
    const call = transport.only('user.logout');
    expect(call.body.params).toEqual([]);
    expect(call.body.auth).toBe('sess-123');
    expect(client.sessionid).toBeNull();
    await client.logout(); // no session: no call
    expect(transport.of('user.logout')).toHaveLength(1);
  });
});

describe('reads', () => {
  const problem = (over: Partial<ZbxProblem>): ZbxProblem => ({
    eventid: '1',
    source: '0',
    object: '0',
    objectid: '500001',
    clock: '1700000000',
    ns: '0',
    r_eventid: '0',
    r_clock: '0',
    correlationid: '0',
    userid: '0',
    name: 'p',
    acknowledged: '0',
    severity: '3',
    opdata: '',
    suppressed: '0',
    ...over,
  });

  it('getHostGroups params', async () => {
    const { transport, client } = await loggedIn('7.0.9', {
      results: { 'hostgroup.get': [{ groupid: '1', name: 'A', extra: 'x' }] },
    });
    expect(await client.getHostGroups()).toEqual([{ groupid: '1', name: 'A' }]);
    expect(transport.only('hostgroup.get').body.params).toEqual({
      output: ['groupid', 'name'],
      with_hosts: true,
    });
  });

  it('getProblems joins trigger.get; missing trigger tolerated; non-trigger problems dropped', async () => {
    const problems = [
      problem({ eventid: '1', objectid: '500001' }),
      problem({ eventid: '2', objectid: '500002' }),
      problem({ eventid: '3', objectid: '500001' }),
      problem({ eventid: '4', objectid: '77', source: '3', object: '4' }),
    ];
    const triggers: ZbxTrigger[] = [
      {
        triggerid: '500001',
        description: 'desc one',
        priority: '3',
        manual_close: '1',
        url: '',
        hosts: [{ hostid: '10001', host: 'core-sw-01', name: 'Core switch 1' }],
      },
    ];
    const { transport, client } = await loggedIn('7.0.9', {
      results: { 'problem.get': problems, 'trigger.get': triggers },
    });
    const out = await client.getProblems();
    expect(out.map((p) => p.eventid)).toEqual(['1', '2', '3']);
    expect(out[0]?.hosts[0]?.host).toBe('core-sw-01');
    expect(out[0]?.manualClose).toBe(true);
    expect(out[1]?.hosts).toEqual([]);
    expect(out[1]?.manualClose).toBe(false);
    expect(out[1]?.triggerDescription).toBe('p');

    expect(transport.only('problem.get').body.params).toEqual({
      output: 'extend',
      selectTags: 'extend',
      selectAcknowledges: 'extend',
      selectSuppressionData: 'extend',
      recent: false,
      sortfield: ['eventid'],
      sortorder: 'DESC',
    });
    expect(transport.only('trigger.get').body.params).toEqual({
      triggerids: ['500001', '500002'],
      selectHosts: ['hostid', 'host', 'name'],
      expandDescription: true,
      output: ['triggerid', 'description', 'manual_close', 'priority', 'status', 'url'],
    });
  });

  // Disabling a trigger removes its problems from Monitoring → Problems, but
  // problem.get keeps returning them, so the client applies the same rule.
  it('getProblems drops problems whose trigger Zabbix reports as disabled', async () => {
    const problems = [
      problem({ eventid: '1', objectid: '500001' }),
      problem({ eventid: '2', objectid: '500002' }),
      problem({ eventid: '3', objectid: '500003' }),
    ];
    const triggers: ZbxTrigger[] = [
      { triggerid: '500001', description: 'live', priority: '3', manual_close: '0', status: '0' },
      { triggerid: '500002', description: 'off', priority: '3', manual_close: '0', status: '1' },
      // no row for 500003: a deleted trigger or a failed join, not a disabled
      // one - it has to survive so the unknown bucket can account for it
    ];
    const { client } = await loggedIn('7.0.9', {
      results: { 'problem.get': problems, 'trigger.get': triggers },
    });
    const out = await client.getProblems();
    expect(out.map((p) => p.eventid)).toEqual(['1', '3']);
  });

  // A 6.0 server asked for an output it does not know simply omits the field;
  // absent must not read as disabled or every problem would vanish.
  it('getProblems keeps problems when the server omits trigger status', async () => {
    const problems = [problem({ eventid: '1', objectid: '500001' })];
    const triggers: ZbxTrigger[] = [
      { triggerid: '500001', description: 'no status field', priority: '3', manual_close: '0' },
    ];
    const { client } = await loggedIn('7.0.9', {
      results: { 'problem.get': problems, 'trigger.get': triggers },
    });
    expect((await client.getProblems()).map((p) => p.eventid)).toEqual(['1']);
  });

  it('getProblems skips trigger.get when there are no problems', async () => {
    const { transport, client } = await loggedIn('7.0.9', { results: { 'problem.get': [] } });
    expect(await client.getProblems()).toEqual([]);
    expect(transport.of('trigger.get')).toHaveLength(0);
  });

  it('getProblems recovers hosts from event.get when trigger.get answers without any', async () => {
    // The field failure: trigger.get returns HTTP 200 and usable triggers, but
    // no `hosts` at all - so every problem would be stranded with no host.
    const problems = [
      problem({ eventid: '1', objectid: '500001' }),
      problem({ eventid: '2', objectid: '500002' }),
    ];
    const triggers: ZbxTrigger[] = [
      { triggerid: '500001', description: 'one', priority: '3', manual_close: '1', url: '' },
      { triggerid: '500002', description: 'two', priority: '3', manual_close: '0', url: '' },
    ];
    const { transport, client } = await loggedIn('7.0.9', {
      results: {
        'problem.get': problems,
        'trigger.get': triggers,
        'event.get': [
          { eventid: '1', hosts: [{ hostid: '10001', host: 'core-sw-01', name: 'Core switch' }] },
          { eventid: '2', hosts: [] },
        ],
      },
    });
    const out = await client.getProblems();
    expect(out[0]?.hosts).toEqual([{ hostid: '10001', host: 'core-sw-01', name: 'Core switch' }]);
    expect(out[0]?.manualClose).toBe(true); // the trigger join is not thrown away
    expect(out[1]?.hosts).toEqual([]);

    // One extra call, for the stranded events only.
    expect(transport.only('event.get').body.params).toEqual({
      eventids: ['1', '2'],
      output: ['eventid'],
      selectHosts: ['hostid', 'host', 'name'],
    });
  });

  it('getProblems does not ask event.get anything when trigger.get gave every host', async () => {
    const { transport, client } = await loggedIn('7.0.9', {
      results: {
        'problem.get': [problem({ eventid: '1', objectid: '500001' })],
        'trigger.get': [
          {
            triggerid: '500001',
            description: 'one',
            priority: '3',
            manual_close: '0',
            url: '',
            hosts: [{ hostid: '10001', host: 'core-sw-01', name: 'Core switch' }],
          },
        ],
      },
    });
    expect((await client.getProblems())[0]?.hosts).toHaveLength(1);
    expect(transport.of('event.get')).toHaveLength(0);
  });

  it('getProblems still answers when the host-recovery event.get fails', async () => {
    // The fallback is a repair, not a dependency: a failed second opinion must
    // not take the app offline and throw away 458 fresh problems.
    const { client } = await loggedIn('7.0.9', {
      results: {
        'problem.get': [problem({ eventid: '1', objectid: '500001' })],
        'trigger.get': [],
      },
      errors: { 'event.get': NOT_AUTHORISED },
    });
    const out = await client.getProblems();
    expect(out).toHaveLength(1);
    expect(out[0]?.hosts).toEqual([]);
  });

  it('getHosts uses selectHostGroups on 7.x and selectGroups on 6.0', async () => {
    const host7: ZbxHost = {
      hostid: '1',
      host: 'h',
      name: 'H',
      status: '0',
      maintenance_status: '0',
      maintenanceid: '0',
      hostgroups: [{ groupid: '9', name: 'G' }],
    };
    const seven = await loggedIn('7.0.9', { results: { 'host.get': [host7] } });
    const hosts7 = await seven.client.getHosts();
    expect(hosts7[0]?.groups).toEqual([{ groupid: '9', name: 'G' }]);
    const p7 = seven.transport.only('host.get').body.params as Record<string, unknown>;
    expect(p7.selectHostGroups).toEqual(['groupid', 'name']);
    expect(p7.selectGroups).toBeUndefined();
    expect(p7).toMatchObject({
      output: [
        'hostid',
        'host',
        'name',
        'status',
        'maintenance_status',
        'maintenanceid',
        'maintenance_from',
      ],
      selectParentTemplates: ['name'],
      selectInterfaces: ['ip', 'dns', 'type', 'main', 'useip'],
    });
    // Disabled hosts have to come back, carrying status, so the model can tell
    // "Zabbix is not monitoring this" from "the join could not resolve it".
    expect(p7.filter).toBeUndefined();

    const host6: ZbxHost = {
      ...host7,
      hostgroups: undefined,
      groups: [{ groupid: '9', name: 'G' }],
    };
    const six = await loggedIn('6.0.30', { results: { 'host.get': [host6] } });
    const hosts6 = await six.client.getHosts();
    expect(hosts6[0]?.groups).toEqual([{ groupid: '9', name: 'G' }]);
    const p6 = six.transport.only('host.get').body.params as Record<string, unknown>;
    expect(p6.selectGroups).toEqual(['groupid', 'name']);
    expect(p6.selectHostGroups).toBeUndefined();

    const sixTwo = await loggedIn('6.2.0', { results: { 'host.get': [] } });
    await sixTwo.client.getHosts();
    expect(
      (sixTwo.transport.only('host.get').body.params as Record<string, unknown>).selectHostGroups,
    ).toBeDefined();
  });

  it('getItems params', async () => {
    const { transport, client } = await loggedIn('7.0.9', { results: { 'item.get': [] } });
    await client.getItems('10001');
    expect(transport.only('item.get').body.params).toEqual({
      hostids: ['10001'],
      output: ['itemid', 'hostid', 'name', 'key_', 'lastvalue', 'lastclock', 'units', 'value_type'],
      selectTags: 'extend',
      monitored: true,
      sortfield: 'name',
    });
  });

  it('getHistory params and numeric filtering', async () => {
    const rows = [
      { itemid: '1', clock: '10', value: '1.5' },
      { itemid: '1', clock: '20', value: 'n/a' },
      { itemid: '1', clock: '30', value: '3' },
    ];
    const { transport, client } = await loggedIn('7.0.9', { results: { 'history.get': rows } });
    const points = await client.getHistory({ itemid: '1', valueType: 0 }, 5);
    expect(points).toEqual([
      { clock: 10, value: 1.5 },
      { clock: 30, value: 3 },
    ]);
    const params = transport.only('history.get').body.params as Record<string, unknown>;
    expect(params).toEqual({
      itemids: ['1'],
      history: 0,
      time_from: 5,
      output: 'extend',
      sortfield: 'clock',
      sortorder: 'ASC',
      limit: 200,
    });
    expect('time_till' in params).toBe(false);

    await client.getHistory({ itemid: '1', valueType: 3 }, 5, 99, 50);
    const second = transport.of('history.get')[1]?.body.params as Record<string, unknown>;
    expect(second).toMatchObject({ history: 3, time_from: 5, time_till: 99, limit: 50 });
  });

  it('getTrends params', async () => {
    const rows = [
      { itemid: '1', clock: '3600', num: '6', value_min: '0', value_avg: '0.9', value_max: '1' },
    ];
    const { transport, client } = await loggedIn('7.0.9', { results: { 'trend.get': rows } });
    const trends = await client.getTrends({ itemid: '1' }, 100, 200);
    expect(trends).toEqual([{ clock: 3600, num: 6, min: 0, avg: 0.9, max: 1 }]);
    expect(transport.only('trend.get').body.params).toEqual({
      itemids: ['1'],
      time_from: 100,
      time_till: 200,
      output: ['itemid', 'clock', 'num', 'value_min', 'value_avg', 'value_max'],
    });
  });

  it('getEvents params and recovery linking', async () => {
    const rows = [
      {
        eventid: '2',
        source: '0',
        object: '0',
        objectid: '5',
        clock: '200',
        ns: '0',
        value: '0',
        acknowledged: '0',
        severity: '0',
        name: 'x',
        r_eventid: '0',
      },
      {
        eventid: '1',
        source: '0',
        object: '0',
        objectid: '5',
        clock: '100',
        ns: '0',
        value: '1',
        acknowledged: '0',
        severity: '4',
        name: 'x',
        r_eventid: '2',
      },
    ];
    const { transport, client } = await loggedIn('7.0.9', { results: { 'event.get': rows } });
    const events = await client.getEvents(50);
    expect(events.map((e) => e.kind)).toEqual(['recovery', 'problem']);
    expect(events[0]?.problemEventid).toBe('1');
    expect(transport.only('event.get').body.params).toEqual({
      source: 0,
      object: 0,
      time_from: 50,
      output: 'extend',
      selectHosts: ['hostid', 'host', 'name'],
      selectAcknowledges: 'extend',
      sortfield: ['clock'],
      sortorder: 'DESC',
      limit: 500,
    });
  });

  it('getEvents selects acknowledges under the spelling the server version knows', async () => {
    // 7.0 renamed select_acknowledges → selectAcknowledges; 7.2 removed the old one
    for (const version of ['7.0.9', '7.2.1']) {
      const { transport, client } = await loggedIn(version);
      await client.getEvents(50);
      const params = transport.only('event.get').body.params as Record<string, unknown>;
      expect(params.selectAcknowledges).toBe('extend');
      expect(params).not.toHaveProperty('select_acknowledges');
    }

    for (const version of ['6.0.30', '6.4.0']) {
      const { transport, client } = await loggedIn(version);
      await client.getEvents(50);
      const params = transport.only('event.get').body.params as Record<string, unknown>;
      expect(params.select_acknowledges).toBe('extend');
      expect(params).not.toHaveProperty('selectAcknowledges');
    }
  });

  it('getUsers params', async () => {
    const { transport, client } = await loggedIn('7.0.9', {
      results: { 'user.get': [{ userid: '1', username: 'ada', name: 'Ada', surname: 'Dawson' }] },
    });
    const users = await client.getUsers();
    expect(users[0]?.displayName).toBe('Ada Dawson');
    expect(transport.only('user.get').body.params).toEqual({
      output: ['userid', 'username', 'name', 'surname'],
    });
  });
});

describe('writes', () => {
  const ids = ['100001', '100002'];

  it('acknowledge: action 2, or 6 with a message', async () => {
    const { transport, client } = await loggedIn();
    await client.acknowledge(ids);
    await client.acknowledge(ids, 'on it');
    await client.acknowledge(ids, '   ');
    const calls = transport.of('event.acknowledge').map((c) => c.body.params);
    expect(calls[0]).toEqual({ eventids: ids, action: ZBX_ACK_ACTION.ACKNOWLEDGE });
    expect(calls[1]).toEqual({
      eventids: ids,
      action: ZBX_ACK_ACTION.ACKNOWLEDGE | ZBX_ACK_ACTION.MESSAGE,
      message: 'on it',
    });
    expect(calls[1]).toMatchObject({ action: 6 });
    expect(calls[2]).toEqual({ eventids: ids, action: 2 });
  });

  it('unacknowledge 16, addMessage 4, changeSeverity 8, suppress 32, unsuppress 64', async () => {
    const { transport, client } = await loggedIn();
    await client.unacknowledge(ids);
    await client.addMessage(ids, 'note');
    await client.changeSeverity(ids, 4);
    await client.suppress(ids, 1_800_003_600);
    await client.suppress(ids, 0);
    await client.unsuppress(ids);
    const calls = transport.of('event.acknowledge').map((c) => c.body.params);
    expect(calls).toEqual([
      { eventids: ids, action: 16 },
      { eventids: ids, action: 4, message: 'note' },
      { eventids: ids, action: 8, severity: 4 },
      { eventids: ids, action: 32, suppress_until: 1_800_003_600 },
      { eventids: ids, action: 32, suppress_until: 0 },
      { eventids: ids, action: 64 },
    ]);
  });

  it('capabilities.manualSuppress follows the version; suppress refuses before 6.2', async () => {
    for (const version of ['6.2.0', '6.4.5', '7.0.9']) {
      const { client } = await loggedIn(version);
      expect(client.capabilities.manualSuppress).toBe(true);
    }

    for (const version of ['6.0.30', '5.4.12']) {
      const { transport, client } = await loggedIn(version);
      expect(client.capabilities.manualSuppress).toBe(false);
      await expect(client.suppress(ids, 0)).rejects.toBeInstanceOf(ZabbixApiError);
      await expect(client.unsuppress(ids)).rejects.toThrow(/6\.2/);
      // nothing was sent to the server
      expect(transport.of('event.acknowledge')).toHaveLength(0);
    }
  });

  it('capabilities.manualSuppress is false while the version is unknown, and the refusal is not a session error', async () => {
    const transport = createMockTransport({ version: '6.0.30' });
    const client = createClient({ server: SERVER, transport, sessionid: 'sess-123' });
    expect(client.version).toBeNull();
    expect(client.capabilities.manualSuppress).toBe(false);
    // suppress() resolves the version first, then refuses
    const error = await client.suppress(ids, 0).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZabbixApiError);
    expect((error as ZabbixApiError).isNotAuthorised).toBe(false);
    expect(client.capabilities.manualSuppress).toBe(false);
  });

  it('close: action 1, or 5 with a message', async () => {
    const { transport, client } = await loggedIn();
    await client.close(ids);
    await client.close(ids, 'fixed');
    const calls = transport.of('event.acknowledge').map((c) => c.body.params);
    expect(calls).toEqual([
      { eventids: ids, action: 1 },
      { eventids: ids, action: 5, message: 'fixed' },
    ]);
  });

  it('assign writes an @assign message with an em dash, action 4, and parses back', async () => {
    const { transport, client } = await loggedIn();
    await client.assign(ids, { username: 'ben', displayName: 'Ben Ortiz' });
    const params = transport.only('event.acknowledge').body.params as {
      action: number;
      message: string;
    };
    expect(params.action).toBe(4);
    expect(params.message).toBe('@assign ben — Ben Ortiz');
    const parsed = parseAssignee([
      {
        id: '1',
        userid: '7',
        username: 'ada',
        displayName: 'Ada Dawson',
        clock: 1,
        message: params.message,
        action: 4,
        oldSeverity: null,
        newSeverity: null,
        suppressUntil: null,
      },
    ]);
    expect(parsed).toMatchObject({ username: 'ben', displayName: 'Ben Ortiz', byUserid: '7' });
  });

  it('createMaintenance params, name and truncation; endMaintenance uses now()', async () => {
    const { transport, client } = await loggedIn();
    const since = 1_800_000_000;
    const till = since + 4 * 3600;
    const m = await client.createMaintenance(
      { hostid: '10002', name: 'KXYZ backup transmitter' },
      { since, till, actor: 'Ada Dawson' },
    );
    expect(m).toEqual({
      maintenanceid: '42',
      name: 'Allclear · KXYZ backup transmitter · Ada Dawson',
      activeSince: since,
      activeTill: till,
    });
    expect(transport.only('maintenance.create').body.params).toEqual({
      name: 'Allclear · KXYZ backup transmitter · Ada Dawson',
      active_since: since,
      active_till: till,
      maintenance_type: 0,
      hosts: [{ hostid: '10002' }],
      timeperiods: [{ timeperiod_type: 0, start_date: since, period: 4 * 3600 }],
    });

    const long = await client.createMaintenance(
      { hostid: '1', name: 'x'.repeat(200) },
      { since, till, actor: 'y' },
    );
    expect(long.name).toHaveLength(128);
    expect(long.name.startsWith('Allclear · xxx')).toBe(true);

    await client.endMaintenance('42', ['10002']);
    expect(transport.only('maintenance.update').body.params).toEqual({
      maintenanceid: '42',
      active_till: 1_800_000_000,
      hosts: [{ hostid: '10002' }],
    });
  });

  it('createMaintenance clamps the period to Zabbix limits and keeps active_till in step', async () => {
    const since = 1_800_000_000;

    // too long: 10 years is rejected by Zabbix, clamp to 999d 23:59
    const long = await loggedIn();
    await long.client.createMaintenance(
      { hostid: '1', name: 'h' },
      { since, till: since + 10 * 365 * 86_400, actor: 'a' },
    );
    const longParams = long.transport.only('maintenance.create').body.params as Record<
      string,
      unknown
    >;
    expect(longParams.active_till).toBe(since + MAX_PERIOD_SECONDS);
    expect(longParams.timeperiods).toEqual([
      { timeperiod_type: 0, start_date: since, period: MAX_PERIOD_SECONDS },
    ]);

    // too short (and inverted) windows come back up to the 5-minute minimum
    const short = await loggedIn();
    await short.client.createMaintenance(
      { hostid: '1', name: 'h' },
      { since, till: since - 3600, actor: 'a' },
    );
    const shortParams = short.transport.only('maintenance.create').body.params as Record<
      string,
      unknown
    >;
    expect(shortParams.active_till).toBe(since + MIN_PERIOD_SECONDS);
    expect(shortParams.timeperiods).toEqual([
      { timeperiod_type: 0, start_date: since, period: MIN_PERIOD_SECONDS },
    ]);

    // the returned window matches what was sent
    const returned = await short.client.createMaintenance(
      { hostid: '1', name: 'h' },
      { since, till: since + FAR_FUTURE_SECONDS, actor: 'a' },
    );
    expect(returned.activeTill).toBe(since + FAR_FUTURE_SECONDS);
    expect(FAR_FUTURE_SECONDS).toBeLessThanOrEqual(MAX_PERIOD_SECONDS);
  });

  it('getMaintenances asks for the four fields the window label needs', async () => {
    const { transport, client } = await loggedIn('7.0.9', {
      results: {
        'maintenance.get': [
          {
            maintenanceid: '42',
            name: 'Allclear · kxyz-tx-01 · Ada Dawson',
            active_since: '1800000000',
            active_till: '1800014400',
          },
          // a window the server answers without a name still normalises
          { maintenanceid: '43', active_since: '0', active_till: '1800003600' },
        ],
      },
    });

    const windows = await client.getMaintenances(['42', '43']);
    expect(transport.only('maintenance.get').body.params).toEqual({
      maintenanceids: ['42', '43'],
      output: ['maintenanceid', 'name', 'active_since', 'active_till'],
    });
    expect(windows).toEqual([
      {
        maintenanceid: '42',
        name: 'Allclear · kxyz-tx-01 · Ada Dawson',
        activeSince: 1_800_000_000,
        activeTill: 1_800_014_400,
      },
      { maintenanceid: '43', name: '', activeSince: 0, activeTill: 1_800_003_600 },
    ]);
  });

  it('getMaintenances without ids answers empty without a round-trip', async () => {
    const { transport, client } = await loggedIn();
    await expect(client.getMaintenances([])).resolves.toEqual([]);
    expect(transport.of('maintenance.get')).toHaveLength(0);
  });

  it('createMaintenance without a returned id fails loudly', async () => {
    const { client } = await loggedIn('7.0.9', {
      results: { 'maintenance.create': { maintenanceids: [] } },
    });
    await expect(
      client.createMaintenance({ hostid: '1', name: 'h' }, { since: 1, till: 2, actor: 'a' }),
    ).rejects.toBeInstanceOf(ZabbixTransportError);
  });
});

describe('links', () => {
  it('build frontend deep links on the normalised server', () => {
    const client = createClient({
      server: 'zabbix.example.com/zabbix/',
      transport: createMockTransport(),
    });
    expect(client.server).toBe('https://zabbix.example.com/zabbix');
    expect(client.links.problem({ eventid: '100002', triggerid: '500002' })).toBe(
      'https://zabbix.example.com/zabbix/tr_events.php?triggerid=500002&eventid=100002',
    );
    expect(client.links.host({ hostid: '1', host: 'kxyz tx/01' })).toBe(
      'https://zabbix.example.com/zabbix/zabbix.php?action=host.view&filter_set=1&filter_name=kxyz%20tx%2F01',
    );
    expect(client.links.latestData({ hostid: '10001' })).toBe(
      'https://zabbix.example.com/zabbix/zabbix.php?action=latest.view&filter_set=1&hostids[]=10001',
    );
  });
});

describe('getEventsByIds', () => {
  const PROBLEM = {
    eventid: '100',
    source: '0',
    object: '0',
    objectid: '55',
    clock: '1800000000',
    ns: '0',
    value: '1',
    acknowledged: '0',
    severity: '4',
    name: 'KXYZ transmitter off air',
    r_eventid: '101',
    hosts: [{ hostid: '1', host: 'kxyz-tx', name: 'KXYZ TX' }],
    acknowledges: [],
  };
  const RECOVERY = { ...PROBLEM, eventid: '101', value: '0', clock: '1800003600', r_eventid: '0' };

  it('follows r_eventid so the recovery - and the resolution time - come back', async () => {
    const { client, transport } = await loggedIn('7.0.9', {
      results: {
        'event.get': (params: unknown) => {
          const ids = (params as { eventids: string[] }).eventids;
          if (ids.includes('100')) return [PROBLEM];
          if (ids.includes('101')) return [RECOVERY];
          return [];
        },
      },
    });

    const events = await client.getEventsByIds(['100']);

    // Two calls: the asked-for event, then the recovery it names.
    expect(transport.of('event.get')).toHaveLength(2);
    expect(transport.of('event.get')[1]?.body.params).toMatchObject({ eventids: ['101'] });

    // linkRecoveryEvents points the recovery back at the problem, which is what
    // lets a caller work out when it ended.
    const recovery = events.find((e) => e.kind === 'recovery');
    expect(recovery?.problemEventid).toBe('100');
    expect(recovery?.clock).toBe(1_800_003_600);
  });

  it('makes no second call when the problem is still open', async () => {
    const { client, transport } = await loggedIn('7.0.9', {
      results: { 'event.get': [{ ...PROBLEM, r_eventid: '0' }] },
    });
    const events = await client.getEventsByIds(['100']);
    expect(transport.of('event.get')).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe('problem');
  });

  it('asks nothing at all for an empty list', async () => {
    const { client, transport } = await loggedIn();
    expect(await client.getEventsByIds([])).toEqual([]);
    expect(transport.of('event.get')).toHaveLength(0);
  });
});
