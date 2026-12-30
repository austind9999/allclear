import { describe, expect, it } from 'vitest';
import { createClient } from '../src/client';
import { createDemoTransport } from '../src/demo/transport';
import type { DemoOptions } from '../src/demo/transport';
import { SEVERITY_NAMES, ZabbixApiError } from '../src/types';
import type { Item, Problem, Severity } from '../src/types';

const NOW = 1_800_000_000;
const SERVER = 'https://demo.example.org';

function setup(options: DemoOptions = {}) {
  const transport = createDemoTransport({
    latencyMs: 0,
    now: () => NOW,
    scenario: 'degraded',
    ...options,
  });
  const client = createClient({ server: SERVER, transport, now: () => NOW });
  return { transport, client };
}

async function signedIn(options: DemoOptions = {}) {
  const ctx = setup(options);
  const session = await ctx.client.login('ada', 'demo');
  return { ...ctx, session };
}

const byId = (problems: Problem[], eventid: string) => problems.find((p) => p.eventid === eventid);

describe('demo transport: session', () => {
  it('reports the version and signs in the demo admin', async () => {
    const { client, session } = await signedIn();
    expect(client.version).toBe('7.0.9');
    expect(session).toMatchObject({
      username: 'ada',
      displayName: 'Ada Dawson',
      type: 2,
      server: SERVER,
      apiVersion: '7.0.9',
    });
    expect(session.sessionid).toBeTruthy();
  });

  it('any username with a non-empty password succeeds; empty password fails', async () => {
    const { client } = setup();
    const s = await client.login('someone', 'pw');
    expect(s.displayName).toBe('Someone');
    expect(s.type).toBe(1);
    await expect(client.login('someone', '')).rejects.toBeInstanceOf(ZabbixApiError);
  });

  it('resume works for a live session and returns null after logout', async () => {
    const { client, session } = await signedIn();
    const again = createClient({ server: SERVER, transport: setup().transport });
    expect(await again.resume(session.sessionid)).toBeNull(); // different transport instance: unknown session

    const same = await client.resume(session.sessionid);
    expect(same?.username).toBe('ada');
    await client.logout();
    expect(await client.resume(session.sessionid)).toBeNull();
  });

  it("'denied' authenticates but sees no host groups, hosts or problems", async () => {
    const { client } = setup();
    const s = await client.login('denied', 'pw');
    expect(s.username).toBe('denied');
    expect(await client.getHostGroups()).toEqual([]);
    expect(await client.getHosts()).toEqual([]);
    expect(await client.getProblems()).toEqual([]);
  });

  it('rejects unauthenticated calls and auth on apiinfo.version', async () => {
    const { transport, client } = setup();
    const err = await client.getHostGroups().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixApiError);
    const res = await transport.post(
      'u',
      { jsonrpc: '2.0', method: 'apiinfo.version', params: [], id: 1 },
      { Authorization: 'Bearer nope' },
    );
    expect((res.json as { error?: { code: number } }).error?.code).toBe(-32602);
    const forged = await transport.post(
      'u',
      { jsonrpc: '2.0', method: 'hostgroup.get', params: {}, id: 2 },
      { Authorization: 'Bearer forged' },
    );
    expect((forged.json as { error?: { data?: string } }).error?.data).toMatch(/Not authorised/);
  });
});

describe('demo transport: reads', () => {
  it('host groups match the example boards and hosts have templates, interfaces and groups', async () => {
    const { client } = await signedIn();
    const groups = (await client.getHostGroups()).map((g) => g.name);
    for (const name of [
      'KXYZ',
      'KXYZ Transmitter Site',
      'KQRS',
      'Streaming',
      'Network',
      'Network Equipment',
      'Firewalls',
      'Virtual machines',
      'Linux servers',
      'Windows Server',
      'Storage',
      'UPS',
      'Office devices',
    ]) {
      expect(groups).toContain(name);
    }
    const hosts = await client.getHosts();
    expect(hosts.length).toBeGreaterThanOrEqual(40);
    // host.get is deliberately unfiltered by status: a disabled host comes back
    // carrying enabled:false so the model can hide its problems the way Zabbix
    // does, without confusing it for a host the problem join could not resolve.
    const legacy = hosts.find((h) => h.host === 'kxyz-tx-legacy');
    expect(legacy?.enabled).toBe(false);
    expect(hosts.filter((h) => h.enabled).length).toBe(hosts.length - 1);
    const tx = hosts.find((h) => h.host === 'kxyz-tx-01');
    expect(tx?.templates).toEqual(['Nautel NV by SNMP']);
    expect(tx?.groups.map((g) => g.name)).toEqual(['KXYZ Transmitter Site']);
    expect(tx?.interfaces[0]).toMatchObject({ kind: 'snmp', main: true, ip: '172.16.10.11' });
    // a host in maintenance from the fixture
    const nas = hosts.find((h) => h.host === 'nas-backup-01');
    expect(nas?.inMaintenance).toBe(true);
    expect(nas?.maintenanceid).toBe('1');
    expect(nas?.maintenanceFrom).toBe(NOW - 3600);
  });

  it('degraded: eight problems covering all six severities, one acknowledged with a message, suppressed ones excluded', async () => {
    const { client } = await signedIn();
    const problems = await client.getProblems();
    expect(problems).toHaveLength(8);
    const severities = new Set(problems.map((p) => p.severity));
    expect([...severities].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    // an unsuppressed Disaster on a host that is not on air (the "N systems down" headline)
    expect(byId(problems, '100009')?.hosts[0]?.host).toBe('win-file-01');
    expect(problems.every((p) => p.hosts.length === 1)).toBe(true);
    // sorted by eventid DESC
    expect(problems.map((p) => Number(p.eventid))).toEqual(
      [...problems.map((p) => Number(p.eventid))].sort((a, b) => b - a),
    );

    const acked = problems.filter((p) => p.acknowledged);
    expect(acked).toHaveLength(1);
    expect(acked[0]?.acknowledges[0]).toMatchObject({
      displayName: 'Ben Ortiz',
      username: 'ben',
      action: 6,
    });
    expect(acked[0]?.acknowledges[0]?.message).toMatch(/Spanning tree/);

    const suppressed = problems.filter((p) => p.suppressed);
    expect(suppressed.map((p) => p.eventid).sort()).toEqual(['100001', '100004']);
    expect(byId(problems, '100004')?.suppressions).toEqual([
      { maintenanceid: null, until: NOW + 3600 },
    ]);
    expect(byId(problems, '100001')?.suppressions).toEqual([
      { maintenanceid: '1', until: NOW + 10800 },
    ]);
    expect(byId(problems, '100003')?.manualClose).toBe(true);
    expect(byId(problems, '100002')?.manualClose).toBe(false);
    expect(byId(problems, '100002')?.clock).toBe(NOW - 1500);
    expect(byId(problems, '100002')?.opdata).toBe('142 W');
  });

  it('scenario switching: all-clear has none, major puts a Disaster at each transmitter site', async () => {
    const { transport, client } = await signedIn();
    transport.setScenario('all-clear');
    expect(transport.scenario).toBe('all-clear');
    expect(await client.getProblems()).toEqual([]);

    transport.setScenario('major');
    const problems = await client.getProblems();
    expect(problems).toHaveLength(10);
    const disasters = problems.filter((p) => p.severity === 5 && !p.suppressed);
    // one KXYZ host and one KQRS host, so the Status headline reads "KXYZ & KQRS off air"
    expect(disasters.map((p) => p.name).sort()).toEqual([
      'File server is unreachable',
      'KQRS site router is unreachable',
      'KXYZ main transmitter off air',
    ]);
    expect(disasters.map((p) => p.hosts[0]?.host).sort()).toEqual([
      'kqrs-site-rtr',
      'kxyz-tx-01',
      'win-file-01',
    ]);
    expect(SEVERITY_NAMES[disasters[0]?.severity as Severity]).toBe('Disaster');
    // the session survives a scenario switch
    expect(await client.getHostGroups()).not.toHaveLength(0);
  });

  it('events: problem events plus resolved pairs, recovery linked to its problem', async () => {
    const { client } = await signedIn();
    const events = await client.getEvents(NOW - 86_400);
    expect(events.length).toBeGreaterThanOrEqual(6 + 4);
    const recoveries = events.filter((e) => e.kind === 'recovery');
    expect(recoveries.map((e) => e.problemEventid).sort()).toEqual(['100901', '100903']);
    expect(events.map((e) => e.clock)).toEqual(
      [...events.map((e) => e.clock)].sort((a, b) => b - a),
    );
    expect(await client.getEvents(NOW - 60, NOW)).toEqual([]);
  });

  it('items are synthesised per host kind with an icmpping item everywhere', async () => {
    const { client } = await signedIn();
    const hosts = await client.getHosts();
    const tx = hosts.find((h) => h.host === 'kxyz-tx-01');
    const ups = hosts.find((h) => h.host === 'ups-studio-a');
    const sw = hosts.find((h) => h.host === 'core-sw-01');
    const nas = hosts.find((h) => h.host === 'nas-studio-01');
    const srv = hosts.find((h) => h.host === 'vm-db-01');
    const printer = hosts.find((h) => h.host === 'printer-lobby');
    const names = async (hostid: string) => (await client.getItems(hostid)).map((i) => i.name);
    expect(await names(tx!.hostid)).toEqual(
      expect.arrayContaining(['Forward power', 'Reflected power', 'PA temperature', 'ICMP ping']),
    );
    expect(await names(ups!.hostid)).toEqual(
      expect.arrayContaining(['Battery charge', 'Load', 'Battery runtime']),
    );
    expect(await names(sw!.hostid)).toEqual(
      expect.arrayContaining(['CPU utilization', 'ICMP loss', 'Uptime']),
    );
    expect(await names(nas!.hostid)).toEqual(
      expect.arrayContaining(['Volume used', 'Disk temperature']),
    );
    expect(await names(srv!.hostid)).toEqual(
      expect.arrayContaining(['CPU utilization', 'Memory utilization', 'Uptime']),
    );
    for (const h of [tx, ups, sw, nas, srv, printer]) {
      const items = await client.getItems(h!.hostid);
      const ping = items.find((i) => i.key === 'icmpping');
      expect(ping).toBeDefined();
      expect(ping?.lastValue).toBe('1');
      expect(ping?.valueType).toBe(3);
      expect(items.every((i) => i.hostid === h!.hostid)).toBe(true);
      // sorted by name
      expect(items.map((i) => i.name)).toEqual(
        [...items.map((i) => i.name)].sort((a, b) => a.localeCompare(b)),
      );
    }
    const fwd = (await client.getItems(tx!.hostid)).find((i) => i.key === 'tx.forward.power');
    expect(Number(fwd?.lastValue)).toBeGreaterThan(3000);
    expect(fwd?.units).toBe('W');
  });

  it('a host with a Disaster "off air" problem reports 0 W and ping 0 since the problem started', async () => {
    const { client } = await signedIn({ scenario: 'major' });
    const tx = (await client.getHosts()).find((h) => h.host === 'kxyz-tx-01')!;
    const items = await client.getItems(tx.hostid);
    expect(items.find((i) => i.key === 'tx.forward.power')?.lastValue).toBe('0');
    expect(items.find((i) => i.key === 'icmpping')?.lastValue).toBe('0');
    const fwd = items.find((i) => i.key === 'tx.forward.power')!;
    const history = await client.getHistory(fwd, NOW - 86_400, NOW);
    expect(history.length).toBeGreaterThan(100);
    expect(history.length).toBeLessThanOrEqual(200);
    expect(history.at(-1)?.value).toBe(0);
    expect(history[0]?.value).toBeGreaterThan(3000);
    expect(history.every((p, i, arr) => i === 0 || p.clock > (arr[i - 1]?.clock ?? 0))).toBe(true);
  });

  it('history and trends are deterministic and cover the requested window', async () => {
    const { client } = await signedIn();
    const sw = (await client.getHosts()).find((h) => h.host === 'core-sw-01')!;
    const ping = (await client.getItems(sw.hostid)).find((i) => i.key === 'icmpping')!;
    const a = await client.getHistory(ping, NOW - 86_400, NOW);
    const b = await client.getHistory(ping, NOW - 86_400, NOW);
    expect(a).toEqual(b);
    expect(a.every((p) => p.value === 1)).toBe(true);

    const trends = await client.getTrends(ping, NOW - 30 * 86_400, NOW);
    expect(trends.length).toBeGreaterThanOrEqual(719);
    expect(trends.length).toBeLessThanOrEqual(722);
    const availability = trends.reduce((s, t) => s + t.avg, 0) / trends.length;
    expect(availability).toBeGreaterThan(0.99);
    expect(availability).toBeLessThanOrEqual(1);
    expect(trends[0]?.num).toBe(6);
  });

  it('users come from the fixture (plus ad-hoc sign-ins)', async () => {
    const { client } = await signedIn();
    const users = await client.getUsers();
    expect(users.map((u) => u.displayName)).toEqual([
      'Ada Dawson',
      'Ben Ortiz',
      'Chidi Okoro',
      'Dana Ruiz',
      'Eli Novak',
    ]);
  });
});

describe('demo transport: writes round-trip', () => {
  it('acknowledge -> acknowledged with the demo user; unacknowledge reverts', async () => {
    const { client } = await signedIn();
    await client.acknowledge(['100002'], 'Heading to the site');
    let p = byId(await client.getProblems(), '100002')!;
    expect(p.acknowledged).toBe(true);
    const last = p.acknowledges.at(-1)!;
    expect(last).toMatchObject({
      displayName: 'Ada Dawson',
      username: 'ada',
      clock: NOW,
      action: 6,
      message: 'Heading to the site',
    });

    await client.unacknowledge(['100002']);
    p = byId(await client.getProblems(), '100002')!;
    expect(p.acknowledged).toBe(false);
    expect(p.acknowledges).toHaveLength(2);
    expect(p.acknowledges.at(-1)?.action).toBe(16);
  });

  it('message, assign and change severity are recorded', async () => {
    const { client } = await signedIn();
    await client.addMessage(['100006'], 'Cable replaced, waiting for link');
    await client.assign(['100006'], { username: 'chidi', displayName: 'Chidi Okoro' });
    await client.changeSeverity(['100006'], 3);
    const p = byId(await client.getProblems(), '100006')!;
    expect(p.severity).toBe(3);
    expect(p.acknowledged).toBe(false);
    const sev = p.acknowledges.find((a) => a.action === 8)!;
    expect(sev.oldSeverity).toBe(2);
    expect(sev.newSeverity).toBe(3);
    expect(p.acknowledges.map((a) => a.message)).toContain('Cable replaced, waiting for link');
    expect(p.acknowledges.some((a) => a.message.startsWith('@assign chidi'))).toBe(true);
    await expect(client.addMessage(['100006'], '   ')).rejects.toBeInstanceOf(ZabbixApiError);
  });

  it('suppress -> suppressed with suppression data; unsuppress clears manual suppressions only', async () => {
    const { client } = await signedIn();
    await client.suppress(['100002'], NOW + 3600);
    let p = byId(await client.getProblems(), '100002')!;
    expect(p.suppressed).toBe(true);
    expect(p.suppressions).toEqual([{ maintenanceid: null, until: NOW + 3600 }]);
    expect(p.acknowledges.at(-1)).toMatchObject({ action: 32, suppressUntil: NOW + 3600 });

    await client.unsuppress(['100002']);
    p = byId(await client.getProblems(), '100002')!;
    expect(p.suppressed).toBe(false);
    expect(p.suppressions).toEqual([]);

    await client.suppress(['100002'], 0);
    p = byId(await client.getProblems(), '100002')!;
    expect(p.suppressions).toEqual([{ maintenanceid: null, until: null }]);

    // a maintenance suppression is not removed by unsuppress
    await client.unsuppress(['100001']);
    expect(byId(await client.getProblems(), '100001')?.suppressed).toBe(true);
  });

  it('maintenance flags the host and suppresses its problems; ending it clears both', async () => {
    const { client } = await signedIn();
    const host = (await client.getHosts()).find((h) => h.host === 'kxyz-tx-02')!;
    const m = await client.createMaintenance(host, {
      since: NOW,
      till: NOW + 4 * 3600,
      actor: 'Ada Dawson',
    });
    expect(m.name).toBe('Allclear · KXYZ backup transmitter · Ada Dawson');

    const after = (await client.getHosts()).find((h) => h.host === 'kxyz-tx-02')!;
    expect(after.inMaintenance).toBe(true);
    expect(after.maintenanceid).toBe(m.maintenanceid);
    expect(after.maintenanceFrom).toBe(NOW);
    const p = byId(await client.getProblems(), '100002')!;
    expect(p.suppressed).toBe(true);
    expect(p.suppressions).toEqual([{ maintenanceid: m.maintenanceid, until: NOW + 4 * 3600 }]);

    // maintenance.update replaces the host list, so ending it must send the hosts back
    await expect(client.endMaintenance(m.maintenanceid, [])).rejects.toThrow(/at least one host/);
    await client.endMaintenance(m.maintenanceid, [host.hostid]);
    const ended = (await client.getHosts()).find((h) => h.host === 'kxyz-tx-02')!;
    expect(ended.inMaintenance).toBe(false);
    expect(ended.maintenanceid).toBeNull();
    expect(byId(await client.getProblems(), '100002')?.suppressed).toBe(false);
  });

  it('getMaintenances answers the windows behind the hosts in maintenance', async () => {
    const { client } = await signedIn();
    const nas = (await client.getHosts()).find((h) => h.host === 'nas-backup-01')!;
    expect(nas.maintenanceid).toBe('1');

    const [window] = await client.getMaintenances([nas.maintenanceid!]);
    expect(window).toMatchObject({ maintenanceid: '1', activeSince: NOW - 3600 });
    // the end host.get never carries: 3 hours from now on the fixture window
    expect(window?.activeTill).toBe(NOW + 10_800);
    expect(window?.name).toBeTruthy();

    // a window the app created is readable straight away
    const host = (await client.getHosts()).find((h) => h.host === 'kxyz-tx-02')!;
    const created = await client.createMaintenance(host, {
      since: NOW,
      till: NOW + 4 * 3600,
      actor: 'Ada Dawson',
    });
    const both = await client.getMaintenances([created.maintenanceid, '1']);
    expect(both.map((m) => m.maintenanceid).sort()).toEqual([created.maintenanceid, '1'].sort());
    expect(both.find((m) => m.maintenanceid === created.maintenanceid)?.activeTill).toBe(
      NOW + 4 * 3600,
    );

    // unknown ids simply do not come back, and no ids never reaches the server
    expect(await client.getMaintenances(['does-not-exist'])).toEqual([]);
    expect(await client.getMaintenances([])).toEqual([]);
  });

  it("'denied' sees no maintenance windows", async () => {
    const { client } = setup();
    await client.login('denied', 'pw');
    expect(await client.getMaintenances(['1'])).toEqual([]);
  });

  it('close removes the problem and adds a linked recovery event; non-closable triggers refuse', async () => {
    const { client } = await signedIn();
    await client.close(['100003'], 'CPU back to normal');
    const problems = await client.getProblems();
    expect(byId(problems, '100003')).toBeUndefined();
    expect(problems).toHaveLength(7);

    const events = await client.getEvents(NOW - 86_400);
    const recovery = events.find((e) => e.kind === 'recovery' && e.problemEventid === '100003');
    expect(recovery).toBeDefined();
    expect(recovery?.clock).toBe(NOW);
    expect(recovery?.hosts[0]?.host).toBe('core-sw-02');
    const problemEvent = events.find((e) => e.eventid === '100003');
    expect(problemEvent?.acknowledges.at(-1)?.message).toBe('CPU back to normal');

    const err = await client.close(['100002']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZabbixApiError);
    expect((err as ZabbixApiError).message).toMatch(/manual closing/);
    expect(byId(await client.getProblems(), '100002')).toBeDefined();
  });

  it('injectProblem fires a fresh Disaster; reset restores the scenario', async () => {
    const { transport, client } = await signedIn();
    const { eventid } = transport.injectProblem();
    const problems = await client.getProblems();
    expect(problems).toHaveLength(9);
    const injected = byId(problems, eventid)!;
    expect(injected.severity).toBe(5);
    expect(injected.clock).toBe(NOW);
    expect(injected.hosts[0]?.host).toBe('automation-01');
    expect(injected.manualClose).toBe(true);

    transport.reset();
    expect(await client.getProblems()).toHaveLength(8);
  });
});

describe('demo transport: version emulation', () => {
  it('6.0: body auth and selectGroups work end to end', async () => {
    const { client } = await signedIn({ version: '6.0.30' });
    expect(client.version).toBe('6.0.30');
    const hosts = await client.getHosts();
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.find((h) => h.host === 'kxyz-tx-01')?.groups.map((g) => g.name)).toEqual([
      'KXYZ Transmitter Site',
    ]);
    expect(await client.getProblems()).toHaveLength(8);
  });

  it('6.0 rejects selectHostGroups; 7.x rejects selectGroups; 7.2 rejects body auth', async () => {
    const six = await signedIn({ version: '6.0.30' });
    const sixRes = await six.transport.post(
      'u',
      {
        jsonrpc: '2.0',
        method: 'host.get',
        params: { selectHostGroups: ['name'] },
        id: 1,
        auth: six.session.sessionid,
      },
      {},
    );
    expect((sixRes.json as { error?: { data?: string } }).error?.data).toMatch(/selectHostGroups/);

    const seven = await signedIn({ version: '7.0.9' });
    const sevenRes = await seven.transport.post(
      'u',
      { jsonrpc: '2.0', method: 'host.get', params: { selectGroups: ['name'] }, id: 1 },
      { Authorization: `Bearer ${seven.session.sessionid}` },
    );
    expect((sevenRes.json as { error?: { data?: string } }).error?.data).toMatch(/selectGroups/);

    const seventyTwo = await signedIn({ version: '7.2.1' });
    const bodyAuth = await seventyTwo.transport.post(
      'u',
      {
        jsonrpc: '2.0',
        method: 'hostgroup.get',
        params: {},
        id: 1,
        auth: seventyTwo.session.sessionid,
      },
      {},
    );
    expect((bodyAuth.json as { error?: { data?: string } }).error?.data).toMatch(/"auth"/);
    expect(await seventyTwo.client.getHostGroups()).not.toHaveLength(0);
  });
});

describe('demo transport: synthesis agrees with the problems', () => {
  const itemsOf = async (client: Awaited<ReturnType<typeof signedIn>>['client'], host: string) => {
    const h = (await client.getHosts()).find((x) => x.host === host)!;
    return { host: h, items: await client.getItems(h.hostid) };
  };
  const value = (items: Item[], key: string): number =>
    Number(items.find((i) => i.key === key)?.lastValue);

  it("a problem's item reads the value in its opdata, not the healthy baseline", async () => {
    const { client } = await signedIn();
    // 'High CPU utilization (over 90% for 5m)', opdata '94 %'
    const sw = await itemsOf(client, 'core-sw-02');
    expect(value(sw.items, 'system.cpu.util')).toBeGreaterThan(90);
    // 'Volume used above 80%', opdata '86 %'
    const nas = await itemsOf(client, 'nas-studio-01');
    expect(value(nas.items, 'vfs.fs.pused')).toBeGreaterThan(80);
    // 'Reflected power above 100 W', opdata '142 W'
    const tx = await itemsOf(client, 'kxyz-tx-02');
    expect(value(tx.items, 'tx.reflected.power')).toBeGreaterThan(100);
    // 'Link down on interface Gi1/0/24': one of the 48 ports is down
    const studio = await itemsOf(client, 'studio-sw-a');
    expect(value(studio.items, 'net.if.up.count')).toBe(47);
    // 'SSL certificate expires in less than 30 days', opdata '21 days'
    const cert = await itemsOf(client, 'stream-web-cert');
    expect(value(cert.items, 'cert.not_after.days')).toBe(21);
    // 'Toner low', opdata '9 %'
    const printer = await itemsOf(client, 'printer-newsroom');
    expect(value(printer.items, 'printer.toner.black')).toBeLessThan(11);

    // a healthy host of the same kind stays healthy
    const healthy = await itemsOf(client, 'core-sw-01');
    expect(value(healthy.items, 'system.cpu.util')).toBeLessThan(20);
    const otherPrinter = await itemsOf(client, 'printer-lobby');
    expect(value(otherPrinter.items, 'printer.toner.black')).toBeGreaterThan(40);
  });

  it('the 24 h history ramps into the problem instead of jumping', async () => {
    const { client } = await signedIn();
    const sw = await itemsOf(client, 'core-sw-02');
    const cpu = sw.items.find((i) => i.key === 'system.cpu.util')!;
    const history = await client.getHistory(cpu, NOW - 86_400, NOW);
    expect(history[0]?.value).toBeLessThan(20); // 24 h ago: healthy
    expect(history.at(-1)?.value).toBeGreaterThan(90); // now: the problem
    // the problem started 45 min ago and ramps over the 30 min before that
    const midway = history.find((p) => p.clock >= NOW - 2700 - 900)!;
    expect(midway.value).toBeGreaterThan(20);
    expect(midway.value).toBeLessThan(90);
  });

  it('an unreachable host stops reporting polled items instead of inventing readings', async () => {
    const { client } = await signedIn({ scenario: 'major' });
    const rtr = await itemsOf(client, 'kqrs-site-rtr');
    const outage = NOW - 480;
    const cpu = rtr.items.find((i) => i.key === 'system.cpu.util')!;
    const uptime = rtr.items.find((i) => i.key === 'system.uptime')!;
    for (const item of [cpu, uptime]) {
      expect(item.lastClock).toBeLessThanOrEqual(outage);
      expect(item.lastClock).toBeGreaterThan(outage - 120);
    }
    // ICMP keeps being polled, so the loss item tells the story
    const loss = rtr.items.find((i) => i.key === 'icmppingloss')!;
    expect(loss.lastValue).toBe('100');
    expect(loss.lastClock).toBe(NOW - (NOW % 60));
    expect(rtr.items.find((i) => i.key === 'icmpping')?.lastValue).toBe('0');
    // and the chart stops at the outage rather than running past it
    const history = await client.getHistory(cpu, NOW - 86_400, NOW);
    expect(history.at(-1)?.clock).toBeLessThanOrEqual(outage);
    expect(history.length).toBeGreaterThan(100);
  });

  it('an unreachable NAS freezes its disk temperature instead of reporting 0 °C', async () => {
    const { client } = await signedIn();
    const nas = await itemsOf(client, 'nas-backup-01'); // Disaster + maintenance in 'degraded'
    const temp = nas.items.find((i) => i.key === 'disk.temp')!;
    expect(Number(temp.lastValue)).toBeGreaterThan(30);
    expect(temp.lastClock).toBeLessThanOrEqual(NOW - 3000);
  });

  it('uptime is seeded per host, so two devices of a kind never read the same', async () => {
    const { client } = await signedIn();
    const uptimes = new Set<string>();
    for (const host of [
      'core-sw-01',
      'studio-sw-a',
      'edge-rtr-01',
      'fw-hq-01',
      'vm-db-01',
      'ntp-01',
    ]) {
      const { items } = await itemsOf(client, host);
      const uptime = items.find((i) => i.key === 'system.uptime')!;
      expect(Number(uptime.lastValue)).toBeGreaterThan(30 * 86_400);
      uptimes.add(uptime.lastValue);
    }
    expect(uptimes.size).toBe(6);
  });

  it('STL, certificate and printer hosts get items of their own', async () => {
    const { client } = await signedIn();
    const names = async (host: string) => (await itemsOf(client, host)).items.map((i) => i.name);
    expect(await names('kxyz-stl-rx')).toEqual(
      expect.arrayContaining(['Link capacity', 'RSL (receive level)', 'Link SNR', 'Errors 24h']),
    );
    expect(await names('stream-web-cert')).toEqual(
      expect.arrayContaining(['Days until certificate expires']),
    );
    expect(await names('printer-lobby')).toEqual(
      expect.arrayContaining(['Black toner', 'Pages printed']),
    );
    // a server that merely also watches a certificate keeps its server items
    expect(await names('vm-web-01')).toEqual(
      expect.arrayContaining(['CPU utilization', 'Memory utilization', 'Uptime']),
    );
    // switches count ports, routers do not
    expect(await names('core-sw-01')).toEqual(expect.arrayContaining(['Ports up']));
    expect(await names('kxyz-site-rtr')).not.toEqual(expect.arrayContaining(['Ports up']));
  });
});

describe('demo transport: a resolved event from yesterday', () => {
  // Fixture 100905 exists so the on-demand fetch path can be exercised for
  // real. Its offsets are deliberately more than 24 h, which is what
  // guarantees it falls before start-of-today whatever the hour.
  const startOfToday = (): number => {
    const d = new Date(NOW * 1000);
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  };

  it('is NOT in the timeline, which only asks from start of today', async () => {
    const { client } = await signedIn();
    const today = await client.getEvents(startOfToday());
    expect(today.some((e) => e.eventid === '100905')).toBe(false);
    // Sanity: the same call does return a same-day resolved event, so the
    // absence above is the time window and not a broken query.
    expect(today.some((e) => e.eventid === '100901')).toBe(true);
  });

  it('IS found by getEventsByIds, with its recovery and resolution time', async () => {
    const { client } = await signedIn();
    const events = await client.getEventsByIds(['100905']);

    const problem = events.find((e) => e.eventid === '100905');
    expect(problem?.kind).toBe('problem');
    expect(problem?.name).toBe('STL receiver lost lock');
    expect(problem?.severity).toBe(5);

    // The r_eventid follow-up is what makes the resolution time knowable.
    const recovery = events.find((e) => e.kind === 'recovery');
    expect(recovery?.problemEventid).toBe('100905');
    expect(problem && recovery && recovery.clock - problem.clock).toBe(10_800);
  });
});
