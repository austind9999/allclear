import { describe, expect, it } from 'vitest';
import type { Host, Problem, ProblemHostRef, Severity } from '@allclear/zabbix-client';
import { FAR_FUTURE_SECONDS, ZBX_ACK_ACTION } from '@allclear/zabbix-client';
import { derive, isCounted, latestAssignee, parseAssignment, tallySystems } from './derive';
import {
  NOW,
  at,
  input,
  mkAck,
  mkBoard,
  mkEvent,
  mkHost,
  mkMaintenance,
  mkProblem,
  mkUser,
  must,
  windowsOf,
} from './testing';
import type { DeriveInput } from './types';
import { UNASSIGNED_BOARD_ID, UNASSIGNED_BOARD_NAME } from './types';

const { ACKNOWLEDGE, MESSAGE, CHANGE_SEVERITY, SUPPRESS, CLOSE, UNACKNOWLEDGE, UNSUPPRESS } =
  ZBX_ACK_ACTION;

const boards = [
  mkBoard({ id: 'kxyz', name: 'KXYZ', groups: ['KXYZ'], pattern: 'kxyz', air: true }),
  mkBoard({ id: 'kqrs', name: 'KQRS', groups: ['KQRS'], air: true }),
  mkBoard({
    id: 'network',
    name: 'Network',
    groups: ['Network'],
    kinds: ['Routers & WAN', 'Switches'],
  }),
  mkBoard({
    id: 'power',
    name: 'Power & environment',
    groups: ['UPS'],
    kinds: ['Power & environment'],
  }),
];

const tx1 = mkHost({
  hostid: 'h1',
  name: 'kxyz-tx-01',
  groups: ['KXYZ'],
  templates: ['Nautel NV Series by SNMP'],
});
const tx2 = mkHost({
  hostid: 'h2',
  name: 'kqrs-tx-01',
  groups: ['KQRS'],
  templates: ['Nautel NV Series by SNMP'],
});
const sw = mkHost({
  hostid: 'h3',
  name: 'core-sw-01',
  groups: ['Network'],
  templates: ['Cisco IOS by SNMP'],
  interfaces: [{ ip: '10.0.0.2', dns: 'core-sw-01.example.net', kind: 'snmp', main: true }],
});
const rtr = mkHost({
  hostid: 'h4',
  name: 'core-rtr-01',
  groups: ['Misc'],
  templates: ['Generic by SNMP'],
});
const ups = mkHost({
  hostid: 'h5',
  name: 'ups-studio-a',
  groups: ['Facilities'],
  templates: ['APC Smart-UPS by SNMP'],
});
const app = mkHost({
  hostid: 'h6',
  name: 'app-01',
  groups: ['Apps'],
  templates: ['Linux by Zabbix agent'],
  interfaces: [{ ip: '', dns: 'app-01.example.net', kind: 'agent', main: true }],
});
const hosts = [tx1, tx2, sw, rtr, ups, app];

const run = (over: Partial<DeriveInput> = {}) => derive(input({ hosts, boards, ...over }));
const disaster = (host = sw, extra = {}) => mkProblem({ severity: 5, hosts: [host], ...extra });

describe('isCounted', () => {
  it('excludes suppressed problems and hosts in maintenance', () => {
    expect(isCounted(mkProblem(), undefined)).toBe(true);
    expect(isCounted(mkProblem(), sw)).toBe(true);
    expect(isCounted(mkProblem({ suppressed: true }), sw)).toBe(false);
    expect(isCounted(mkProblem(), mkHost({ inMaintenance: true }))).toBe(false);
  });
});

describe('derive · hosts', () => {
  it('builds host views with kind, board, template, address and interface label', () => {
    const d = run();
    const v = must(d.hostsById.get('h1'));
    expect(v.kind).toBe('Transmitters');
    expect(v.boardId).toBe('kxyz');
    expect(v.boardName).toBe('KXYZ');
    expect(v.byPattern).toBe(false);
    expect(v.primaryTemplate).toBe('Nautel NV Series by SNMP');
    expect(v.address).toBe('10.0.0.1');
    expect(v.iface).toBe('SNMP');
    expect(v.status).toBe('OK');
    expect(v.ok).toBe(true);
    expect(v.worst).toBeNull();
    expect(must(d.hostsById.get('h3')).address).toBe('10.0.0.2');
    const a = must(d.hostsById.get('h6'));
    expect(a.address).toBe('app-01.example.net');
    expect(a.iface).toBe('Zabbix agent');
    expect(d.hostViews.map((h) => h.hostid)).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
  });

  it('prefers the main interface and copes with none', () => {
    const two = mkHost({
      hostid: 'x1',
      name: 'x1',
      interfaces: [
        { ip: '1.1.1.1', dns: '', kind: 'agent', main: false },
        { ip: '2.2.2.2', dns: '', kind: 'ipmi', main: true },
      ],
    });
    const none = mkHost({ hostid: 'x2', name: 'x2', interfaces: [], templates: [] });
    const d = run({ hosts: [two, none] });
    expect(must(d.hostsById.get('x1')).address).toBe('2.2.2.2');
    expect(must(d.hostsById.get('x1')).iface).toBe('IPMI');
    expect(must(d.hostsById.get('x2')).address).toBe('No interface');
    expect(must(d.hostsById.get('x2')).iface).toBe('');
    expect(must(d.hostsById.get('x2')).primaryTemplate).toBe('No template');
  });

  it('assigns by group, by kind, by pattern fallback, or to Unassigned', () => {
    const stl = mkHost({
      hostid: 'h7',
      name: 'kxyz-stl-01',
      groups: ['Misc'],
      templates: ['Generic by SNMP'],
    });
    const d = run({ hosts: [...hosts, stl] });
    expect(must(d.hostsById.get('h4')).boardId).toBe('network'); // kind Routers & WAN
    expect(must(d.hostsById.get('h5')).boardId).toBe('power'); // kind Power & environment
    expect(must(d.hostsById.get('h6')).boardId).toBe(UNASSIGNED_BOARD_ID);
    expect(must(d.hostsById.get('h6')).boardName).toBe(UNASSIGNED_BOARD_NAME);
    const s = must(d.hostsById.get('h7'));
    expect(s.boardId).toBe('kxyz');
    expect(s.byPattern).toBe(true);
    expect(must(d.boardsById.get('kxyz')).byPatternCount).toBe(1);
  });

  it('orders a host’s problems severity desc then newest, and rolls up the worst counted one', () => {
    const p1 = mkProblem({ eventid: 'p1', severity: 2, clock: NOW - 100, hosts: [sw] });
    const p2 = mkProblem({ eventid: 'p2', severity: 4, clock: NOW - 500, hosts: [sw] });
    const p3 = mkProblem({ eventid: 'p3', severity: 4, clock: NOW - 50, hosts: [sw] });
    const d = run({ problems: [p1, p2, p3] });
    const v = must(d.hostsById.get('h3'));
    expect(v.problems.map((p) => p.eventid)).toEqual(['p3', 'p2', 'p1']);
    expect(v.counted).toHaveLength(3);
    expect(v.worst).toBe(4);
    expect(v.status).toBe('Degraded');
    expect(v.ok).toBe(false);
  });

  it('attaches a multi-host problem to every host it names', () => {
    const d = run({ problems: [mkProblem({ severity: 3, hosts: [sw, rtr] })] });
    expect(must(d.hostsById.get('h3')).problems).toHaveLength(1);
    expect(must(d.hostsById.get('h4')).problems).toHaveLength(1);
    expect(must(d.problems[0]).hostName).toBe('core-sw-01');
  });

  it('Information never makes a host unhealthy', () => {
    const d = run({
      problems: [mkProblem({ severity: 1, hosts: [sw] }), mkProblem({ severity: 0, hosts: [rtr] })],
    });
    for (const id of ['h3', 'h4']) {
      const v = must(d.hostsById.get(id));
      expect(v.ok).toBe(true);
      expect(v.worst).toBeNull();
      expect(v.status).toBe('OK');
      expect(v.counted).toHaveLength(1);
    }
    expect(d.healthy).toBe(6);
    expect(d.headline).toEqual({
      text: 'All systems healthy',
      tone: 'ok',
      sub: '2 more problems · 6 of 6 hosts healthy',
    });
    expect(d.sevCounts.find((s) => s.key === 'info')?.n).toBe(2);
    expect(d.active).toHaveLength(2);
    expect(d.worstActive).toBe(1);
    expect(must(d.problems[1]).label).toBe('Information');
  });

  it('a Warning makes a host unhealthy without degrading the headline', () => {
    const d = run({ problems: [mkProblem({ severity: 2, hosts: [ups] })] });
    const v = must(d.hostsById.get('h5'));
    expect(v.ok).toBe(false);
    expect(v.status).toBe('Warning');
    expect(d.headline).toEqual({
      text: 'All systems healthy',
      tone: 'ok',
      sub: '1 more problem · 5 of 6 hosts healthy',
    });
  });
});

// problem.get's selectAcknowledges returns only `userid`, so an unresolved
// acknowledgement reads as a bare number. The detail screen's history showed
// "By 14" while the status line two inches above it showed the person's name,
// because only the status line went through the user lookup.
describe('derive · who performed an action', () => {
  const ada = mkUser({ userid: '14', username: 'ada', name: 'Ada', surname: 'Dawson' });
  // what normalizeAcknowledge produces when the API gave it nothing but an id
  const bare = mkAck({ userid: '14', username: null, displayName: '14' });

  it('resolves the name onto every acknowledgement, not just the status line', () => {
    const p = disaster(sw, { acknowledged: true, acknowledges: [bare] });
    const pv = must(run({ problems: [p], users: [ada] }).problems[0]);
    expect(pv.ackedBy).toBe('Ada Dawson');
    // the same record the detail history and the timeline read
    expect(pv.problem.acknowledges[0]?.displayName).toBe('Ada Dawson');
  });

  it('leaves the raw id when the user list cannot account for it', () => {
    // A Zabbix account that cannot see other users gets a short list; showing
    // the id beats inventing a name.
    const p = disaster(sw, { acknowledged: true, acknowledges: [bare] });
    const pv = must(run({ problems: [p], users: [] }).problems[0]);
    expect(pv.problem.acknowledges[0]?.displayName).toBe('14');
  });

  it('never overwrites a name the API already expanded', () => {
    const expanded = mkAck({ userid: '14', username: 'ada', displayName: 'Ada From The API' });
    const p = disaster(sw, { acknowledged: true, acknowledges: [expanded] });
    const pv = must(run({ problems: [p], users: [ada] }).problems[0]);
    expect(pv.problem.acknowledges[0]?.displayName).toBe('Ada From The API');
  });
});

describe('derive · suppression and maintenance', () => {
  it('suppressed problems are listed but never counted', () => {
    const p = disaster(sw, {
      suppressed: true,
      suppressions: [{ maintenanceid: null, until: null }],
    });
    const d = run({ problems: [p] });
    const v = must(d.hostsById.get('h3'));
    expect(v.problems).toHaveLength(1);
    expect(v.counted).toHaveLength(0);
    expect(v.ok).toBe(true);
    expect(v.status).toBe('OK');
    expect(d.problems).toHaveLength(1);
    expect(d.counted).toHaveLength(0);
    expect(d.active).toHaveLength(0);
    expect(d.acked).toHaveLength(1);
    expect(d.suppressedCount).toBe(1);
    expect(d.sevCounts.every((s) => s.n === 0)).toBe(true);
    expect(d.headline).toEqual({
      text: 'All systems healthy',
      tone: 'ok',
      sub: '1 suppressed · 6 of 6 hosts healthy',
    });
    expect(must(d.boardsById.get('network')).ok).toBe(true);
    const pv = must(d.problems[0]);
    expect(pv.state).toBe('suppressed');
    expect(pv.stateText).toBe('Suppressed · Indefinitely');
    expect(pv.suppressedUntil).toBeNull();
    expect(pv.suppressLabel).toBe('Indefinitely');
    expect(pv.counted).toBe(false);
    expect(pv.active).toBe(false);
  });

  it('states how much longer the latest suppression lasts', () => {
    const p = disaster(sw, {
      suppressed: true,
      suppressions: [
        { maintenanceid: null, until: at(10, 11) },
        { maintenanceid: null, until: at(10, 41) },
      ],
    });
    const pv = must(run({ problems: [p] }).problems[0]);
    expect(pv.suppressedUntil).toBe(at(10, 41));
    // now is 09:41, so the latest end is an hour out
    expect(pv.stateText).toBe('Suppressed · 1 hour');
    expect(pv.suppressLabel).toBe('1 hour');
  });

  it('rounds the remaining suppression to minutes and never falls below one', () => {
    const almostAnHour = disaster(sw, {
      suppressed: true,
      suppressions: [{ maintenanceid: null, until: at(10, 39) }],
    });
    expect(must(run({ problems: [almostAnHour] }).problems[0]).stateText).toBe(
      'Suppressed · 58 minutes',
    );

    // an end that has already passed still reads as a whole minute, never "less than a minute"
    const expired = disaster(sw, {
      suppressed: true,
      suppressions: [{ maintenanceid: null, until: NOW - 30 }],
    });
    const pv = must(run({ problems: [expired] }).problems[0]);
    expect(pv.stateText).toBe('Suppressed · 1 minute');
    expect(pv.suppressLabel).toBe('1 minute');
  });

  it('a host in maintenance is excluded from status, headline and counts', () => {
    const swMaint: Host = { ...sw, inMaintenance: true, maintenanceid: 'm1' };
    const p = disaster(swMaint, {
      suppressed: true,
      suppressions: [{ maintenanceid: 'm1', until: at(13, 41) }],
    });
    const d = run({ hosts: [tx1, tx2, swMaint, rtr, ups, app], problems: [p] });
    const v = must(d.hostsById.get('h3'));
    expect(v.inMaintenance).toBe(true);
    expect(v.status).toBe('Maintenance');
    expect(v.ok).toBe(true);
    expect(v.worst).toBeNull();
    expect(v.problems).toHaveLength(1);
    expect(v.counted).toHaveLength(0);
    const pv = must(d.problems[0]);
    expect(pv.state).toBe('maintenance');
    expect(pv.stateText).toBe('Maintenance · 4 hours');
    expect(pv.active).toBe(false);
    expect(d.acked).toHaveLength(1);
    expect(d.headline).toEqual({
      text: 'All systems healthy',
      tone: 'ok',
      sub: '1 suppressed · 6 of 6 hosts healthy',
    });
    expect(must(d.boardsById.get('network')).status).toBe('OK');
  });

  it('maintenance wins over the suppressed flag even when Zabbix has not flagged the problem yet', () => {
    const swMaint: Host = { ...sw, inMaintenance: true, maintenanceid: 'm1' };
    const d = run({ hosts: [swMaint], problems: [disaster(swMaint)] });
    const pv = must(d.problems[0]);
    expect(pv.state).toBe('maintenance');
    expect(pv.stateText).toBe('Maintenance');
    expect(pv.counted).toBe(false);
    expect(d.headline.text).toBe('All systems healthy');
  });

  it('mixes counted and suppressed problems in the sub-line', () => {
    const d = run({
      problems: [
        disaster(sw, { suppressed: true, suppressions: [{ maintenanceid: null, until: null }] }),
        mkProblem({ severity: 2, hosts: [ups] }),
      ],
    });
    expect(d.headline).toEqual({
      text: 'All systems healthy',
      tone: 'ok',
      sub: '1 more problem · 1 suppressed · 5 of 6 hosts healthy',
    });
  });
});

describe('derive · maintenance windows', () => {
  const swMaint: Host = { ...sw, inMaintenance: true, maintenanceid: 'm1' };

  it('reads the end off the window the store fetched, so the tag can say how long', () => {
    const d = run({
      hosts: [swMaint],
      maintenances: windowsOf(mkMaintenance({ activeSince: NOW - 3600, activeTill: at(13, 41) })),
    });
    const v = must(d.hostsById.get('h3'));
    expect(v.maintenanceTill).toBe(at(13, 41));
    expect(v.maintenanceLabel).toBe('4 hours');
  });

  it('says nothing when no window is known and no problem carries one', () => {
    const v = must(run({ hosts: [swMaint] }).hostsById.get('h3'));
    expect(v.maintenanceTill).toBeNull();
    expect(v.maintenanceLabel).toBeNull();

    // another window's record says nothing about this host's
    const other = run({
      hosts: [swMaint],
      maintenances: windowsOf(mkMaintenance({ maintenanceid: 'm2' })),
    });
    expect(must(other.hostsById.get('h3')).maintenanceLabel).toBeNull();
  });

  it('falls back to the suppression the window stamped on the host’s problems', () => {
    const d = run({
      hosts: [swMaint],
      problems: [
        disaster(swMaint, {
          suppressed: true,
          suppressions: [
            { maintenanceid: 'm1', until: at(10, 41) },
            { maintenanceid: 'm1', until: at(13, 41) },
          ],
        }),
      ],
    });
    const v = must(d.hostsById.get('h3'));
    // the latest end wins
    expect(v.maintenanceTill).toBe(at(13, 41));
    expect(v.maintenanceLabel).toBe('4 hours');

    // a manual suppression on the same host says nothing about the window
    const manual = run({
      hosts: [swMaint],
      problems: [
        disaster(swMaint, {
          suppressed: true,
          suppressions: [{ maintenanceid: null, until: at(13, 41) }],
        }),
      ],
    });
    expect(must(manual.hostsById.get('h3')).maintenanceLabel).toBeNull();
  });

  it('the fetched window wins over the suppression, and an ended window still reads "1 minute"', () => {
    const d = run({
      hosts: [swMaint],
      problems: [
        disaster(swMaint, {
          suppressed: true,
          suppressions: [{ maintenanceid: 'm1', until: at(13, 41) }],
        }),
      ],
      maintenances: windowsOf(mkMaintenance({ activeTill: at(10, 41) })),
    });
    expect(must(d.hostsById.get('h3')).maintenanceLabel).toBe('1 hour');

    const gone = run({
      hosts: [swMaint],
      maintenances: windowsOf(mkMaintenance({ activeTill: NOW - 10 })),
    });
    expect(must(gone.hostsById.get('h3')).maintenanceLabel).toBe('1 minute');
  });

  it('"until removed" is open-ended: a till, but no duration worth printing', () => {
    const d = run({
      hosts: [swMaint],
      problems: [
        disaster(swMaint, {
          suppressed: true,
          suppressions: [{ maintenanceid: 'm1', until: NOW + FAR_FUTURE_SECONDS }],
        }),
      ],
      maintenances: windowsOf(mkMaintenance({ activeTill: NOW + FAR_FUTURE_SECONDS })),
    });
    const v = must(d.hostsById.get('h3'));
    expect(v.maintenanceTill).toBe(NOW + FAR_FUTURE_SECONDS);
    expect(v.maintenanceLabel).toBeNull();
    // and the row does not print "999 days" either
    expect(must(d.problems[0]).stateText).toBe('Maintenance');
  });

  it('the problem row reads the same window as the host tag', () => {
    const d = run({
      hosts: [swMaint],
      problems: [disaster(swMaint, { suppressed: true, suppressions: [] })],
      maintenances: windowsOf(mkMaintenance({ activeTill: at(13, 41) })),
    });
    const pv = must(d.problems[0]);
    expect(pv.state).toBe('maintenance');
    // the problem carries no suppression at all; the window still names the duration
    expect(pv.stateText).toBe('Maintenance · 4 hours');
    expect(must(d.hostsById.get('h3')).maintenanceLabel).toBe('4 hours');
  });

  it('a host that is not in maintenance never carries a window', () => {
    const d = run({ hosts: [sw], maintenances: windowsOf(mkMaintenance()) });
    const v = must(d.hostsById.get('h3'));
    expect(v.maintenanceTill).toBeNull();
    expect(v.maintenanceLabel).toBeNull();
  });
});

describe('derive · headline', () => {
  it('is all clear with no problems', () => {
    const d = run();
    expect(d.headline).toEqual({
      text: 'All systems healthy',
      tone: 'ok',
      sub: '6 of 6 hosts healthy',
    });
    expect(d.total).toBe(6);
    expect(d.healthy).toBe(6);
    expect(d.suppressedCount).toBe(0);
    expect(d.worstActive).toBeNull();
    expect(d.onAirSummary).toBe('All 2 on air');
  });

  it('counts systems down and the remaining problems', () => {
    const d = run({
      problems: [
        disaster(sw),
        mkProblem({ severity: 3, hosts: [app] }),
        mkProblem({ severity: 2, hosts: [ups] }),
      ],
    });
    expect(d.headline).toEqual({
      text: '1 system down',
      tone: 'down',
      sub: '2 more problems · 3 of 6 hosts healthy',
    });
    expect(d.sevCounts.map((s) => s.n)).toEqual([1, 0, 1, 1, 0]);
    expect(d.sevCounts.map((s) => s.label)).toEqual([
      'Disaster',
      'High',
      'Average',
      'Warning',
      'Info',
    ]);
    expect(d.worstActive).toBe(5);
  });

  it('pluralises systems down', () => {
    const d = run({ problems: [disaster(sw), disaster(app)] });
    expect(d.headline).toEqual({
      text: '2 systems down',
      tone: 'down',
      sub: '0 more problems · 4 of 6 hosts healthy',
    });
  });

  it('reports degraded when the worst counted severity is Average or High', () => {
    const d = run({
      problems: [
        mkProblem({ severity: 4, hosts: [app] }),
        mkProblem({ severity: 2, hosts: [ups] }),
      ],
    });
    expect(d.headline).toEqual({
      text: '1 system degraded',
      tone: 'degraded',
      sub: '1 more problem · 4 of 6 hosts healthy',
    });
    const two = run({
      problems: [
        mkProblem({ severity: 4, hosts: [app] }),
        mkProblem({ severity: 3, hosts: [ups] }),
      ],
    });
    expect(two.headline.text).toBe('2 systems degraded');
  });

  it('names off-air boards when an on-air board is Down', () => {
    const d = run({ problems: [disaster(tx1), disaster(tx2)] });
    expect(d.headline).toEqual({
      text: 'KXYZ & KQRS off air',
      tone: 'down',
      sub: '0 more problems · 4 of 6 hosts healthy',
    });
    expect(d.onAirSummary).toBe('2 of 2 need attention');
    expect(d.onAir.map((b) => b.status)).toEqual(['Down', 'Down']);

    const one = run({ problems: [disaster(tx1), mkProblem({ severity: 3, hosts: [sw] })] });
    expect(one.headline).toEqual({
      text: 'KXYZ off air',
      tone: 'down',
      sub: '1 more problem · 4 of 6 hosts healthy',
    });
    expect(one.onAirSummary).toBe('1 of 2 need attention');
  });

  it('a suppressed Disaster on an on-air board does not take it off air', () => {
    const d = run({ problems: [disaster(tx1, { suppressed: true })] });
    expect(d.headline.text).toBe('All systems healthy');
    expect(d.onAirSummary).toBe('All 2 on air');
  });

  it('says so when there are no on-air boards', () => {
    const d = run({ boards: boards.filter((b) => !b.air) });
    expect(d.onAirSummary).toBe('No on-air boards');
    expect(d.onAir).toEqual([]);
  });

  it('counts host groups from hosts, or from the supplied list', () => {
    expect(run().groupCount).toBe(6);
    expect(
      run({
        hostGroups: [
          { groupid: '1', name: 'A' },
          { groupid: '2', name: 'B' },
        ],
      }).groupCount,
    ).toBe(2);
  });
});

describe('derive · problems', () => {
  it('sorts severity desc then newest first and indexes by eventid', () => {
    const problems = [
      mkProblem({ eventid: 'p1', severity: 2, clock: NOW - 100, hosts: [sw] }),
      mkProblem({ eventid: 'p2', severity: 5, clock: NOW - 500, hosts: [sw] }),
      mkProblem({ eventid: 'p3', severity: 4, clock: NOW - 300, hosts: [sw] }),
      mkProblem({ eventid: 'p4', severity: 5, clock: NOW - 50, hosts: [sw] }),
    ];
    const d = run({ problems });
    expect(d.problems.map((p) => p.eventid)).toEqual(['p4', 'p2', 'p3', 'p1']);
    expect(d.problemsById.get('p3')?.severity).toBe(4);
  });

  it('fills host, board, age and time', () => {
    const pv = must(run({ problems: [mkProblem({ clock: NOW - 720, hosts: [sw] })] }).problems[0]);
    expect(pv.host?.hostid).toBe('h3');
    expect(pv.hostid).toBe('h3');
    expect(pv.hostName).toBe('core-sw-01');
    expect(pv.boardId).toBe('network');
    expect(pv.boardName).toBe('Network');
    expect(pv.age).toBe('12m');
    expect(pv.time).toBe('09:29');
    expect(pv.sevKey).toBe('high');
    expect(pv.label).toBe('High');
    expect(pv.state).toBe('unacked');
    expect(pv.stateText).toBe('Unacked');
    expect(pv.active).toBe(true);
    expect(pv.counted).toBe(true);
    expect(pv.canClose).toBe(false);
    expect(pv.severityChanged).toBe(false);
    expect(pv.suppressedUntil).toBeUndefined();
    expect(pv.suppressLabel).toBeNull();
  });

  // Disabling a host in Zabbix removes its problems from Monitoring -> Problems.
  // The app used to keep showing them: host.get asked for status 0 only, so a
  // disabled host vanished from the host list while problem.get still returned
  // its problems, which then surfaced as "N problems on N systems that are not
  // in your Zabbix host list".
  describe('a host disabled in Zabbix', () => {
    const off = mkHost({
      hostid: 'hoff',
      name: 'mediaconverter-01',
      groups: ['Network'],
      enabled: false,
    });
    const offRef: ProblemHostRef = {
      hostid: 'hoff',
      host: 'mediaconverter-01',
      name: 'mediaconverter-01',
    };

    it('is not a host, and its problems are gone rather than stray', () => {
      const d = run({
        hosts: [...hosts, off],
        problems: [mkProblem({ eventid: 'onDisabled', severity: 4, hosts: [offRef] })],
      });
      expect(d.problemsById.has('onDisabled')).toBe(false);
      expect(d.hostViews.some((h) => h.hostid === 'hoff')).toBe(false);
      expect(d.unknown.systems).toEqual([]);
      expect(d.unknown.note).toBeNull();
      // the six enabled hosts, all healthy - the disabled one is not a system
      expect(d.total).toBe(6);
      expect(d.healthy).toBe(6);
    });

    it('does not take a problem it shares with an enabled host', () => {
      const d = run({
        hosts: [...hosts, off],
        problems: [
          mkProblem({
            eventid: 'shared',
            severity: 4,
            hosts: [offRef, { hostid: 'h3', host: 'core-sw-01', name: 'core-sw-01' }],
          }),
        ],
      });
      expect(d.problemsById.has('shared')).toBe(true);
      expect(must(d.problemsById.get('shared')).counted).toBe(true);
    });

    it('keeps its events out of the timeline', () => {
      const d = run({
        hosts: [...hosts, off],
        events: [mkEvent({ eventid: 'e-off', clock: NOW - 60, hosts: [offRef] })],
      });
      expect(d.timeline.some((t) => t.id.startsWith('e-off'))).toBe(false);
    });

    // The distinction that matters: "Zabbix is not monitoring this host" is not
    // the same as "the problem named a hostid nothing resolved". Hiding the
    // second would turn a visibly wrong count into an invisibly wrong one.
    it('does not hide a problem whose hostid resolves to nothing at all', () => {
      const d = run({
        hosts: [...hosts, off],
        problems: [
          mkProblem({
            eventid: 'ghost',
            severity: 4,
            hosts: [{ hostid: 'zz', host: 'ghost-01', name: 'ghost-01' }],
          }),
        ],
      });
      expect(d.problemsById.has('ghost')).toBe(true);
      expect(d.unknown.systems.map((s) => s.name)).toEqual(['ghost-01']);
      expect(d.total).toBe(7);
    });
  });

  it('copes with problems whose host is unknown or missing', () => {
    const d = run({
      problems: [
        mkProblem({ eventid: 'none', hosts: [] }),
        mkProblem({
          eventid: 'ghost',
          hosts: [{ hostid: 'zz', host: 'ghost-01', name: 'ghost-01' }],
        }),
      ],
    });
    const none = must(d.problemsById.get('none'));
    expect(none.host).toBeNull();
    expect(none.hostid).toBeNull();
    expect(none.hostName).toBe('Unknown host');
    expect(none.boardId).toBeNull();
    expect(none.boardName).toBe('Not in host list');
    expect(none.linked).toBe(false);
    const ghost = must(d.problemsById.get('ghost'));
    expect(ghost.host).toBeNull();
    expect(ghost.hostid).toBe('zz');
    expect(ghost.hostName).toBe('ghost-01');
    expect(ghost.boardName).toBe('Not in host list');
    expect(ghost.linked).toBe(false);

    // Both still count, so both need a system to count against. The 6 known
    // hosts stay healthy - and `total` grows, so "6 of 6 hosts healthy" (which
    // this test used to assert) is no longer sayable.
    expect(none.counted).toBe(true);
    expect(ghost.counted).toBe(true);
    expect(d.healthy).toBe(6);
    expect(d.total).toBe(8);
    expect(d.unknown.systems.map((s) => [s.hostid, s.name, s.status])).toEqual([
      ['zz', 'ghost-01', 'Degraded'],
      [null, 'Unknown host', 'Degraded'],
    ]);
    expect(d.unknown.unhealthy).toBe(2);
    expect(d.unknown.note).toBe('2 problems on 2 systems that are not in your Zabbix host list');
    expect(d.headline).toEqual({
      text: '2 systems degraded',
      tone: 'degraded',
      sub: '0 more problems · 6 of 8 hosts healthy',
    });
  });

  it('acknowledged problems still count for status but are not active', () => {
    const ack = mkAck({
      displayName: 'Ada Dawson',
      action: ACKNOWLEDGE | MESSAGE,
      message: 'Looking into it',
    });
    const d = run({ problems: [disaster(sw, { acknowledged: true, acknowledges: [ack] })] });
    const pv = must(d.problems[0]);
    expect(pv.state).toBe('acked');
    expect(pv.stateText).toBe('Acked · Ada D.');
    expect(pv.ackedBy).toBe('Ada Dawson');
    expect(pv.messages.map((m) => m.message)).toEqual(['Looking into it']);
    expect(pv.active).toBe(false);
    expect(pv.counted).toBe(true);
    expect(d.active).toHaveLength(0);
    expect(d.acked).toHaveLength(1);
    expect(d.counted).toHaveLength(1);
    expect(d.worstActive).toBeNull();
    expect(must(d.hostsById.get('h3')).status).toBe('Down');
    expect(d.headline.text).toBe('1 system down');
  });

  it('uses the latest acknowledger and orders messages oldest first', () => {
    const acks = [
      mkAck({
        displayName: 'Ben Ortiz',
        action: ACKNOWLEDGE | MESSAGE,
        message: 'second',
        clock: NOW - 300,
      }),
      mkAck({
        displayName: 'Ada Dawson',
        action: ACKNOWLEDGE | MESSAGE,
        message: 'first',
        clock: NOW - 600,
      }),
      mkAck({
        displayName: 'Chidi Okoro',
        action: MESSAGE,
        message: 'third (message only)',
        clock: NOW - 100,
      }),
    ];
    const pv = must(
      run({ problems: [disaster(sw, { acknowledged: true, acknowledges: acks })] }).problems[0],
    );
    expect(pv.ackedBy).toBe('Ben Ortiz');
    expect(pv.stateText).toBe('Acked · Ben O.');
    expect(pv.messages.map((m) => m.message)).toEqual(['first', 'second', 'third (message only)']);
  });

  it('resolves acknowledgement names from the user list when the API only gave us a userid', () => {
    // problem.get's selectAcknowledges returns userid only, so normalize falls back to the id
    const users = [
      mkUser({ userid: '10', username: 'ada', name: 'Ada', surname: 'Dawson' }),
      mkUser({ userid: '11', username: 'ben', name: 'Ben', surname: 'Ortiz' }),
    ];
    const acks = [
      mkAck({
        userid: '11',
        username: '',
        displayName: '11',
        action: ACKNOWLEDGE,
        clock: NOW - 300,
      }),
      mkAck({ userid: '10', username: '', displayName: '', action: ACKNOWLEDGE, clock: NOW - 600 }),
    ];
    const p = disaster(sw, { acknowledged: true, acknowledges: acks });

    const withUsers = must(run({ problems: [p], users }).problems[0]);
    expect(withUsers.ackedBy).toBe('Ben Ortiz');
    expect(withUsers.stateText).toBe('Acked · Ben O.');

    // without the user list the raw id is all there is
    expect(must(run({ problems: [p] }).problems[0]).ackedBy).toBe('11');
  });

  it('keeps a display name the API already provided and resolves the assignee by username', () => {
    const users = [
      mkUser({ userid: '11', username: 'ben', name: 'Ben', surname: 'Ortiz' }),
      mkUser({ userid: '12', username: 'chidi', name: 'Chidi', surname: 'Okoro' }),
    ];
    // event.get (7.x) expands the user: that name wins over anything in the list
    const named = mkAck({
      userid: '11',
      displayName: 'Ben O. (on call)',
      action: ACKNOWLEDGE,
      clock: NOW - 300,
    });
    const acked = must(
      run({ problems: [disaster(sw, { acknowledged: true, acknowledges: [named] })], users })
        .problems[0],
    );
    expect(acked.ackedBy).toBe('Ben O. (on call)');

    // an @assign message without a display name gets one from the user list
    const bare = mkAck({
      userid: '11',
      action: MESSAGE,
      message: '@assign chidi',
      clock: NOW - 200,
    });
    const assigned = must(
      run({ problems: [disaster(sw, { acknowledges: [bare] })], users }).problems[0],
    );
    expect(assigned.assignee).toEqual({
      username: 'chidi',
      displayName: 'Chidi Okoro',
      clock: NOW - 200,
      byUserid: '11',
    });
    expect(assigned.stateText).toBe('→ Chidi');

    // unknown username: the username stands in, as before
    const unknown = mkAck({
      userid: '11',
      action: MESSAGE,
      message: '@assign nobody',
      clock: NOW - 200,
    });
    const stranger = must(
      run({ problems: [disaster(sw, { acknowledges: [unknown] })], users }).problems[0],
    );
    expect(stranger.assignee?.displayName).toBe('nobody');
  });

  it('reads the assignee from the latest @assign message and hides it from messages', () => {
    const acks = [
      mkAck({
        userid: '7',
        action: MESSAGE,
        message: '@assign dana — Dana Ruiz',
        clock: NOW - 900,
      }),
      mkAck({
        userid: '7',
        action: MESSAGE,
        message: '@assign chidi — Chidi Okoro',
        clock: NOW - 400,
      }),
      mkAck({ action: MESSAGE, message: 'Swapping the PSU', clock: NOW - 200 }),
    ];
    const pv = must(run({ problems: [disaster(sw, { acknowledges: acks })] }).problems[0]);
    expect(pv.assignee).toEqual({
      username: 'chidi',
      displayName: 'Chidi Okoro',
      clock: NOW - 400,
      byUserid: '7',
    });
    expect(pv.stateText).toBe('→ Chidi');
    expect(pv.state).toBe('unacked');
    expect(pv.active).toBe(true);
    expect(pv.messages.map((m) => m.message)).toEqual(['Swapping the PSU']);
  });

  it('parses assignment messages defensively', () => {
    expect(
      parseAssignment(mkAck({ message: '@assign eli — Eli Novak', clock: 5, userid: '3' })),
    ).toEqual({
      username: 'eli',
      displayName: 'Eli Novak',
      clock: 5,
      byUserid: '3',
    });
    expect(parseAssignment(mkAck({ message: '@assign eli' }))?.displayName).toBe('eli');
    expect(parseAssignment(mkAck({ message: '@assign ' }))).toBeNull();
    expect(parseAssignment(mkAck({ message: 'assign eli' }))).toBeNull();
    expect(latestAssignee([])).toBeNull();
  });

  it('flags a severity that was changed on this event', () => {
    const changed = mkAck({ action: CHANGE_SEVERITY, oldSeverity: 3, newSeverity: 5 });
    expect(
      must(run({ problems: [disaster(sw, { acknowledges: [changed] })] }).problems[0])
        .severityChanged,
    ).toBe(true);
    // the trigger later went back to its own severity
    expect(
      must(
        run({ problems: [mkProblem({ severity: 4, hosts: [sw], acknowledges: [changed] })] })
          .problems[0],
      ).severityChanged,
    ).toBe(false);
    const same = mkAck({ action: CHANGE_SEVERITY, oldSeverity: 5, newSeverity: 5 });
    expect(
      must(run({ problems: [disaster(sw, { acknowledges: [same] })] }).problems[0]).severityChanged,
    ).toBe(false);
  });

  it('exposes manual close', () => {
    expect(
      must(run({ problems: [disaster(sw, { manualClose: true })] }).problems[0]).canClose,
    ).toBe(true);
  });
});

describe('derive · boards', () => {
  it('keeps configured order and appends Unassigned last only when it has hosts', () => {
    const d = run();
    expect(d.boards.map((b) => b.id)).toEqual([
      'kxyz',
      'kqrs',
      'network',
      'power',
      UNASSIGNED_BOARD_ID,
    ]);
    const last = must(d.boards[4]);
    expect(last.isUnassigned).toBe(true);
    expect(last.name).toBe(UNASSIGNED_BOARD_NAME);
    expect(last.air).toBe(false);
    expect(last.hosts.map((h) => h.hostid)).toEqual(['h6']);
    expect(last.rulesLine).toBe('Hosts that match no board');
    expect(last.ruleCount).toBe(0);

    const allAssigned = run({ hosts: hosts.filter((h) => h.hostid !== 'h6') });
    expect(allAssigned.boards.map((b) => b.id)).toEqual(['kxyz', 'kqrs', 'network', 'power']);
    expect(allAssigned.boardsById.has(UNASSIGNED_BOARD_ID)).toBe(false);
  });

  it('rolls hosts up into sections in kind order with problem hosts first', () => {
    const sw2 = mkHost({
      hostid: 'h7',
      name: 'core-sw-02',
      groups: ['Network'],
      templates: ['Cisco IOS by SNMP'],
    });
    const d = run({ hosts: [...hosts, sw2], problems: [mkProblem({ severity: 3, hosts: [sw2] })] });
    const b = must(d.boardsById.get('network'));
    expect(b.hosts.map((h) => h.hostid)).toEqual(['h3', 'h4', 'h7']);
    expect(b.sections.map((s) => s.kind)).toEqual(['Routers & WAN', 'Switches']);
    expect(must(b.sections[1]).hosts.map((h) => h.hostid)).toEqual(['h7', 'h3']);
    expect(b.problemHosts.map((h) => h.hostid)).toEqual(['h7']);
    expect(b.worst).toBe(3);
    expect(b.ok).toBe(false);
    expect(b.status).toBe('Degraded');
    expect(b.summary).toBe('1 of 3 need attention');
    expect(b.rulesLine).toBe('Host groups: Network · Kinds: Routers & WAN, Switches');
    expect(b.ruleCount).toBe(3);
    expect(b.byPatternCount).toBe(0);
    expect(must(d.boardsById.get('kxyz')).ruleCount).toBe(2);
    expect(must(d.boardsById.get('kxyz')).summary).toBe('All 1 healthy');
  });

  it('orders problem hosts worst first', () => {
    const sw2 = mkHost({
      hostid: 'h7',
      name: 'core-sw-02',
      groups: ['Network'],
      templates: ['Cisco IOS by SNMP'],
    });
    const d = run({
      hosts: [...hosts, sw2],
      problems: [
        mkProblem({ severity: 3, hosts: [sw] }),
        disaster(sw2),
        mkProblem({ severity: 4, hosts: [rtr] }),
      ],
    });
    const b = must(d.boardsById.get('network'));
    expect(b.problemHosts.map((h) => h.hostid)).toEqual(['h7', 'h4', 'h3']);
    expect(b.status).toBe('Down');
    expect(b.summary).toBe('3 of 3 need attention');
  });

  it('describes an empty board', () => {
    const d = run({ boards: [...boards, mkBoard({ id: 'empty', name: 'Empty' })] });
    const b = must(d.boardsById.get('empty'));
    expect(b.hosts).toEqual([]);
    expect(b.sections).toEqual([]);
    expect(b.summary).toBe('No hosts match yet');
    expect(b.rulesLine).toBe('No rules yet');
    expect(b.ruleCount).toBe(0);
    expect(b.status).toBe('OK');
    expect(b.ok).toBe(true);
  });

  it('sorts infrastructure worst first and keeps configured order otherwise', () => {
    expect(run().infra.map((b) => b.id)).toEqual(['network', 'power', UNASSIGNED_BOARD_ID]);
    const d = run({ problems: [disaster(ups), mkProblem({ severity: 3, hosts: [sw] })] });
    expect(d.infra.map((b) => b.id)).toEqual(['power', 'network', UNASSIGNED_BOARD_ID]);
    expect(d.onAir.map((b) => b.id)).toEqual(['kxyz', 'kqrs']);
  });
});

describe('derive · timeline', () => {
  it('lists today’s events and actions newest first', () => {
    const ackE1 = mkAck({
      id: 'ack-e1',
      displayName: 'Ada Dawson',
      action: ACKNOWLEDGE | MESSAGE,
      message: 'on it',
      clock: at(8, 30),
    });
    const e1 = mkProblem({
      eventid: 'e1',
      name: 'Transmitter off air',
      severity: 5,
      clock: at(8, 0),
      acknowledged: true,
      acknowledges: [ackE1],
      hosts: [tx1],
    });
    const e2 = mkProblem({
      eventid: 'e2',
      name: 'Link degraded',
      severity: 4,
      clock: at(9, 0, -1),
      acknowledges: [
        mkAck({ action: ACKNOWLEDGE, displayName: 'Ben Ortiz', clock: at(10, 0, -1) }), // yesterday: excluded
        mkAck({
          action: SUPPRESS,
          displayName: 'Ben Ortiz',
          clock: at(9, 0),
          suppressUntil: at(13, 0),
        }),
        mkAck({
          action: CHANGE_SEVERITY,
          displayName: 'Ben Ortiz',
          clock: at(9, 10),
          oldSeverity: 3,
          newSeverity: 4,
        }),
        mkAck({ action: CLOSE, displayName: 'Ben Ortiz', clock: at(9, 20) }),
      ],
      hosts: [sw],
    });
    const events = [
      mkEvent({
        eventid: 'e1',
        name: 'Transmitter off air',
        severity: 5,
        clock: at(8, 0),
        acknowledges: [ackE1],
        hosts: [tx1],
      }),
      mkEvent({
        eventid: 'r0',
        kind: 'recovery',
        name: 'Reachable again',
        clock: at(7, 55),
        problemEventid: 'e0',
        hosts: [rtr],
      }),
      mkEvent({ eventid: 'old', name: 'Yesterday', severity: 3, clock: at(9, 0, -1), hosts: [sw] }),
    ];
    const d = run({ problems: [e1, e2], events });
    expect(d.timeline.map((t) => [t.time, t.kind, t.tone])).toEqual([
      ['09:20', 'Closed manually', 'ok'],
      ['09:10', 'Severity changed to High', 'severity'],
      ['09:00', 'Suppressed', 'neutral'],
      ['08:30', 'Acknowledged by Ada D.', 'accent'],
      ['08:00', 'Disaster · acked', 'severity'],
      ['07:55', 'Resolved', 'ok'],
    ]);
    const problemEntry = must(d.timeline[4]);
    expect(problemEntry.title).toBe('Transmitter off air');
    expect(problemEntry.hostName).toBe('kxyz-tx-01');
    expect(problemEntry.severity).toBe(5);
    expect(problemEntry.eventid).toBe('e1');
    expect(must(d.timeline[1]).severity).toBe(4);
    expect(must(d.timeline[1]).title).toBe('Link degraded');
    expect(must(d.timeline[5]).eventid).toBe('e0');
    expect(must(d.timeline[5]).hostName).toBe('core-rtr-01');
    expect(new Set(d.timeline.map((t) => t.id)).size).toBe(d.timeline.length);
    expect(d.lastResolvedTime).toBe('07:55');
  });

  it('marks an event acked from its own acknowledges when the problem is gone, and has no resolved time without recoveries', () => {
    const events = [
      mkEvent({
        eventid: 'gone',
        severity: 3,
        clock: at(6, 0),
        acknowledges: [mkAck({ action: ACKNOWLEDGE, clock: at(6, 5) })],
      }),
      mkEvent({ eventid: 'fresh', severity: 2, clock: at(7, 0) }),
    ];
    const d = run({ events });
    expect(d.timeline.map((t) => t.kind)).toEqual([
      'Warning',
      'Acknowledged by Ada D.',
      'Average · acked',
    ]);
    expect(d.lastResolvedTime).toBeNull();
  });

  it('records an undone acknowledgement and an undone suppression, like the problem history does', () => {
    const events = [
      mkEvent({
        eventid: 'e1',
        name: 'Link degraded',
        severity: 3,
        clock: at(8, 0),
        acknowledges: [
          mkAck({ id: 'a1', action: ACKNOWLEDGE, displayName: 'Ada Dawson', clock: at(8, 10) }),
          mkAck({ id: 'a2', action: UNACKNOWLEDGE, displayName: 'Ada Dawson', clock: at(8, 20) }),
          mkAck({
            id: 'a3',
            action: SUPPRESS,
            displayName: 'Ada Dawson',
            clock: at(8, 30),
            suppressUntil: at(12, 0),
          }),
          mkAck({ id: 'a4', action: UNSUPPRESS, displayName: 'Ada Dawson', clock: at(8, 40) }),
        ],
        hosts: [sw],
      }),
    ];
    const d = run({ events });
    expect(d.timeline.map((t) => [t.time, t.kind, t.tone])).toEqual([
      ['08:40', 'Unsuppressed', 'neutral'],
      ['08:30', 'Suppressed', 'neutral'],
      ['08:20', 'Acknowledgement removed', 'neutral'],
      ['08:10', 'Acknowledged by Ada D.', 'accent'],
      ['08:00', 'Average', 'severity'],
    ]);
  });

  it('is empty when nothing happened today', () => {
    const d = run({ events: [mkEvent({ clock: at(12, 0, -1) })] });
    expect(d.timeline).toEqual([]);
    expect(d.lastResolvedTime).toBeNull();
  });
});

// ───────────────────────────── the roll-up must never contradict itself ─────────────────────────────

/**
 * The shape observed on a real Zabbix 7.4 server: 469 monitored hosts, 458
 * problems, 264 of them suppressed, 194 counted (136 Average · 3 Warning · 55
 * Info) - and NOT ONE of the counted problems joinable to a host, because
 * trigger.get answered without `hosts`.
 *
 * The screen read "136 systems degraded" over "58 more problems · 264
 * suppressed · 469 of 469 hosts healthy": 139 problems at Warning or worse,
 * and every host green. Those cannot both be true.
 */
const FIELD = { hosts: 469, suppressed: 264, average: 136, warning: 3, info: 55 };

/** `count` acknowledged, counted problems at one severity. */
function strays(count: number, severity: Severity): Problem[] {
  return Array.from({ length: count }, (_, i) =>
    mkProblem({ eventid: `stray-${severity}-${i}`, severity, hosts: [], acknowledged: true }),
  );
}

/** The field's data, with `hostsOf` deciding what (if anything) each counted problem names. */
function fieldInput(hostsOf: (i: number) => ProblemHostRef[] = () => []): DeriveInput {
  const many: Host[] = Array.from({ length: FIELD.hosts }, (_, i) =>
    mkHost({
      hostid: `f${i}`,
      name: `kxyz-node-${String(i).padStart(3, '0')}`,
      groups: ['Network'],
      templates: ['Cisco IOS by SNMP'],
    }),
  );
  const counted = [
    ...strays(FIELD.average, 3),
    ...strays(FIELD.warning, 2),
    ...strays(FIELD.info, 1),
  ].map((p, i) => ({ ...p, hosts: hostsOf(i) }));
  const suppressed = Array.from({ length: FIELD.suppressed }, (_, i) =>
    mkProblem({ eventid: `sup-${i}`, severity: 3, hosts: [], suppressed: true }),
  );
  return input({ hosts: many, boards, problems: [...counted, ...suppressed] });
}

const onKnownHosts = (i: number): ProblemHostRef[] => [
  { hostid: `f${i}`, host: `kxyz-node-${i}`, name: `kxyz-node-${i}` },
];
const onGhostHosts = (i: number): ProblemHostRef[] => [
  { hostid: `zz${i}`, host: `gone-${i}`, name: `gone-${i}` },
];

describe('derive · 469 hosts, 458 problems, none of them joinable (the field defect)', () => {
  it('cannot say "469 of 469 hosts healthy" while it counts 139 problems at Warning or worse', () => {
    const d = derive(fieldInput());

    // The counting half of the screen was right and stays right.
    expect(d.problems).toHaveLength(458);
    expect(d.counted).toHaveLength(194);
    expect(d.suppressedCount).toBe(264);
    expect(d.sevCounts.map((s) => s.n)).toEqual([0, 0, 136, 3, 55]);

    // The half that was wrong. The 469 known hosts really are healthy; the 194
    // counted problems now weigh on a system of their own, so the sentence
    // that made the screen impossible is unreachable.
    expect(d.healthy).toBe(469);
    expect(d.total).toBe(470);
    expect(d.headline.sub).not.toContain('469 of 469');
    expect(d.headline).toEqual({
      text: '1 system degraded',
      tone: 'degraded',
      sub: '193 more problems · 264 suppressed · 469 of 470 hosts healthy',
    });

    // Nothing was dropped, and the bucket says so out loud.
    expect(d.unknown.problems).toHaveLength(194);
    expect(d.unknown.systems).toHaveLength(1);
    expect(must(d.unknown.systems[0]).hostid).toBeNull();
    expect(d.unknown.unhealthy).toBe(1);
    expect(d.unknown.note).toBe('194 problems on 1 system that is not in your Zabbix host list');
  });

  it('names one system per unresolvable hostid when the trigger did give hosts', () => {
    const d = derive(fieldInput(onGhostHosts));
    expect(d.unknown.systems).toHaveLength(194);
    expect(d.unknown.unhealthy).toBe(139); // Information never makes a system unhealthy
    expect(d.healthy).toBe(469);
    expect(d.total).toBe(469 + 194);
    expect(d.headline.text).toBe('136 systems degraded');
    expect(must(d.unknown.systems[0]).name).toMatch(/^gone-\d+$/);
  });

  it('puts every counted problem back on a real host once the join is repaired', () => {
    // What the client's event.get fallback recovers: the same problems, now
    // naming hosts that host.get did return.
    const d = derive(fieldInput(onKnownHosts));
    expect(d.unknown.problems).toHaveLength(0);
    expect(d.unknown.note).toBeNull();
    expect(d.total).toBe(469);
    expect(d.healthy).toBe(469 - 139); // the 55 Info-only hosts stay healthy
    expect(d.headline.text).toBe('136 systems degraded');
    expect(d.headline.sub).toBe('58 more problems · 264 suppressed · 330 of 469 hosts healthy');
  });
});

describe('derive · roll-up invariants', () => {
  const scenarios: [string, DeriveInput][] = [
    ['nothing at all', input({ hosts, boards })],
    ['the field defect', fieldInput()],
    ['the field defect with hostids', fieldInput(onGhostHosts)],
    ['the field defect repaired', fieldInput(onKnownHosts)],
    [
      'a mix of linked, unlinked, suppressed and maintenance',
      input({
        hosts: [...hosts, mkHost({ hostid: 'h7', name: 'win-01', inMaintenance: true })],
        boards,
        problems: [
          disaster(sw),
          mkProblem({ severity: 3, hosts: [app] }),
          mkProblem({ severity: 3, hosts: [app] }),
          mkProblem({ severity: 2, hosts: [ups] }),
          mkProblem({ severity: 1, hosts: [rtr] }),
          mkProblem({ severity: 5, hosts: [], suppressed: true }),
          mkProblem({ severity: 5, hosts: [] }),
          mkProblem({ severity: 4, hosts: [{ hostid: 'zz', host: 'gone-01', name: 'gone-01' }] }),
          mkProblem({ severity: 5, hosts: [mkHost({ hostid: 'h7', inMaintenance: true })] }),
        ],
      }),
    ],
  ];

  for (const [what, given] of scenarios) {
    describe(what, () => {
      const d = derive(given);

      it('never claims a system is down or degraded while every system reads healthy', () => {
        if (/^\d+ systems? (down|degraded)$/.test(d.headline.text)) {
          expect(d.healthy).toBeLessThan(d.total);
        }
        if (d.healthy === d.total) expect(d.headline.tone).toBe('ok');
      });

      it('cannot report more unhealthy systems than there are non-healthy systems', () => {
        const worsts = [
          ...d.hostViews.map((h) => h.worst),
          ...d.unknown.systems.map((s) => s.worst),
        ];
        const { down, degraded } = tallySystems(worsts);
        expect(down + degraded).toBeLessThanOrEqual(d.total - d.healthy);
      });

      it('counts every system exactly once and never calls an unknown one healthy', () => {
        expect(d.total).toBe(d.hostViews.length + d.unknown.systems.length);
        expect(d.healthy).toBe(d.hostViews.filter((h) => h.ok).length);
        expect(d.healthy).toBeLessThanOrEqual(d.total - d.unknown.systems.length);
      });

      it('gives every counted problem exactly one system to count against', () => {
        const onAHost = new Set(d.hostViews.flatMap((h) => h.counted.map((p) => p.eventid)));
        const inTheBucket = new Set(d.unknown.problems.map((p) => p.eventid));
        for (const p of d.counted) {
          expect(onAHost.has(p.eventid) || inTheBucket.has(p.eventid)).toBe(true);
        }
        for (const id of inTheBucket) expect(onAHost.has(id)).toBe(false);
        expect(d.unknown.problems.every((p) => p.counted)).toBe(true);
        expect(d.unknown.systems.reduce((n, s) => n + s.problems.length, 0)).toBe(
          d.unknown.problems.length,
        );
      });

      it('splits every problem the same way in both directions', () => {
        expect(d.active.length + d.acked.length).toBe(d.problems.length);
        expect(d.suppressedCount).toBe(d.problems.length - d.counted.length);
        expect(d.sevCounts.reduce((n, s) => n + s.n, 0)).toBe(d.counted.length);
      });
    });
  }
});
