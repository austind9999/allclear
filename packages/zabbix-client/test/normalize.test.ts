import { describe, expect, it } from 'vitest';
import {
  displayNameOf,
  linkRecoveryEvents,
  normalizeAcknowledge,
  normalizeEvent,
  normalizeHost,
  normalizeItem,
  normalizeMaintenance,
  normalizeProblem,
  normalizeSession,
  normalizeSuppression,
  normalizeTrend,
  normalizeUser,
  toFlag,
  toNumber,
  toSeverity,
} from '../src/normalize';
import type { ZbxAcknowledge, ZbxEvent, ZbxHost, ZbxProblem, ZbxTrigger } from '../src/types';

const baseHost: ZbxHost = {
  hostid: '10001',
  host: 'kxyz-tx-01',
  name: 'KXYZ main transmitter',
  status: '0',
  maintenance_status: '0',
  maintenanceid: '0',
  maintenance_from: '0',
  parentTemplates: [{ templateid: '1', name: 'Nautel NV by SNMP' }],
  interfaces: [
    { interfaceid: '1', ip: '172.16.10.11', dns: '', type: '2', main: '1' },
    { interfaceid: '2', ip: '', dns: 'tx.example.org', type: '1', main: '0' },
    { interfaceid: '3', ip: '172.16.10.12', dns: '', type: '3', main: '1' },
    { interfaceid: '4', ip: '172.16.10.13', dns: '', type: '4', main: '1' },
    { interfaceid: '5', ip: '172.16.10.14', dns: '', type: '9', main: '1' },
  ],
};

describe('scalars', () => {
  it('toSeverity clamps to 0-5 and tolerates junk', () => {
    expect(toSeverity('3')).toBe(3);
    expect(toSeverity(5)).toBe(5);
    expect(toSeverity('9')).toBe(5);
    expect(toSeverity('-2')).toBe(0);
    expect(toSeverity('abc')).toBe(0);
    expect(toSeverity(undefined)).toBe(0);
    expect(toSeverity(null)).toBe(0);
    expect(toSeverity('4.7')).toBe(4);
  });

  it('toNumber / toFlag', () => {
    expect(toNumber('12')).toBe(12);
    expect(toNumber('', 7)).toBe(7);
    expect(toNumber('x', 7)).toBe(7);
    expect(toFlag('1')).toBe(true);
    expect(toFlag('0')).toBe(false);
    expect(toFlag(undefined)).toBe(false);
    expect(toFlag(true)).toBe(true);
  });

  it('displayNameOf falls back name+surname -> username -> userid', () => {
    expect(displayNameOf({ userid: '1', name: 'Ada', surname: 'Dawson', username: 'ada' })).toBe(
      'Ada Dawson',
    );
    expect(displayNameOf({ userid: '1', name: '', surname: 'Dawson', username: 'ada' })).toBe(
      'Dawson',
    );
    expect(displayNameOf({ userid: '1', name: '', surname: '', username: 'ada' })).toBe('ada');
    expect(displayNameOf({ userid: '1', name: ' ', surname: '', username: ' ' })).toBe('1');
    expect(displayNameOf({ userid: '1' })).toBe('1');
  });
});

describe('normalizeHost', () => {
  it('reads 7.x hostgroups', () => {
    const h = normalizeHost({
      ...baseHost,
      hostgroups: [{ groupid: '11', name: 'KXYZ Transmitter Site' }],
    });
    expect(h.groups).toEqual([{ groupid: '11', name: 'KXYZ Transmitter Site' }]);
    expect(h.enabled).toBe(true);
    expect(h.inMaintenance).toBe(false);
    expect(h.maintenanceid).toBeNull();
    expect(h.maintenanceFrom).toBeNull();
    expect(h.templates).toEqual(['Nautel NV by SNMP']);
  });

  it('reads 6.0 groups and prefers hostgroups when both exist', () => {
    const sixOh = normalizeHost({ ...baseHost, groups: [{ groupid: '11', name: 'Site' }] });
    expect(sixOh.groups.map((g) => g.groupid)).toEqual(['11']);
    const both = normalizeHost({
      ...baseHost,
      groups: [{ groupid: '1', name: 'old' }],
      hostgroups: [{ groupid: '2', name: 'new' }],
    });
    expect(both.groups.map((g) => g.groupid)).toEqual(['2']);
  });

  it('maps interface types and main flag; unknown types default to agent', () => {
    const h = normalizeHost(baseHost);
    expect(h.interfaces.map((i) => i.kind)).toEqual(['snmp', 'agent', 'ipmi', 'jmx', 'agent']);
    expect(h.interfaces.map((i) => i.main)).toEqual([true, false, true, true, true]);
    expect(h.interfaces[1]?.dns).toBe('tx.example.org');
  });

  it('maintenance fields and disabled status', () => {
    const h = normalizeHost({
      ...baseHost,
      status: '1',
      maintenance_status: '1',
      maintenanceid: '9',
      maintenance_from: '1700000000',
    });
    expect(h.enabled).toBe(false);
    expect(h.inMaintenance).toBe(true);
    expect(h.maintenanceid).toBe('9');
    expect(h.maintenanceFrom).toBe(1700000000);
  });

  it('falls back to the technical name and tolerates missing arrays', () => {
    const h = normalizeHost({
      ...baseHost,
      name: '',
      parentTemplates: undefined,
      interfaces: undefined,
    });
    expect(h.name).toBe('kxyz-tx-01');
    expect(h.templates).toEqual([]);
    expect(h.interfaces).toEqual([]);
    expect(h.groups).toEqual([]);
  });
});

describe('normalizeAcknowledge', () => {
  const base: ZbxAcknowledge = {
    acknowledgeid: '5',
    userid: '2',
    eventid: '100',
    clock: '1700000100',
    message: 'looking',
    action: '6',
    old_severity: '0',
    new_severity: '0',
  };

  it('display name from expanded user fields, username, then userid', () => {
    expect(
      normalizeAcknowledge({ ...base, name: 'Ben', surname: 'Ortiz', username: 'ben' }).displayName,
    ).toBe('Ben Ortiz');
    expect(normalizeAcknowledge({ ...base, username: 'ben' }).displayName).toBe('ben');
    expect(normalizeAcknowledge(base).displayName).toBe('2');
    expect(normalizeAcknowledge(base).username).toBeNull();
  });

  it('severities only when the change-severity bit is set', () => {
    const plain = normalizeAcknowledge({ ...base, old_severity: '3', new_severity: '4' });
    expect(plain.oldSeverity).toBeNull();
    expect(plain.newSeverity).toBeNull();
    const changed = normalizeAcknowledge({
      ...base,
      action: '8',
      old_severity: '3',
      new_severity: '4',
    });
    expect(changed.oldSeverity).toBe(3);
    expect(changed.newSeverity).toBe(4);
    expect(changed.action).toBe(8);
  });

  it('suppressUntil only for suppress actions; 0 = indefinitely', () => {
    expect(
      normalizeAcknowledge({ ...base, suppress_until: '1700003600' }).suppressUntil,
    ).toBeNull();
    expect(
      normalizeAcknowledge({ ...base, action: '32', suppress_until: '1700003600' }).suppressUntil,
    ).toBe(1700003600);
    expect(normalizeAcknowledge({ ...base, action: '32', suppress_until: '0' }).suppressUntil).toBe(
      0,
    );
  });
});

describe('normalizeSuppression', () => {
  it("maps '0' to null for both fields", () => {
    expect(normalizeSuppression({ maintenanceid: '0', suppress_until: '0' })).toEqual({
      maintenanceid: null,
      until: null,
    });
    expect(normalizeSuppression({ maintenanceid: '7', suppress_until: '1700003600' })).toEqual({
      maintenanceid: '7',
      until: 1700003600,
    });
  });
});

describe('normalizeProblem', () => {
  const problem: ZbxProblem = {
    eventid: '100002',
    source: '0',
    object: '0',
    objectid: '500002',
    clock: '1700000000',
    ns: '0',
    r_eventid: '0',
    r_clock: '0',
    correlationid: '0',
    userid: '0',
    name: 'Reflected power above 100 W',
    acknowledged: '0',
    severity: '4',
    opdata: '142 W',
    suppressed: '0',
    tags: [{ tag: 'scope', value: 'performance' }],
    acknowledges: [],
    suppression_data: [],
  };
  const trigger: ZbxTrigger = {
    triggerid: '500002',
    description: 'Reflected power on KXYZ backup transmitter has been above 100 W for 5 minutes',
    priority: '4',
    manual_close: '1',
    url: 'https://docs.example.org/tx',
    hosts: [{ hostid: '10002', host: 'kxyz-tx-02', name: 'KXYZ backup transmitter' }],
  };

  it('joins trigger hosts, manual close, description and url', () => {
    const p = normalizeProblem(problem, trigger);
    expect(p.triggerid).toBe('500002');
    expect(p.severity).toBe(4);
    expect(p.clock).toBe(1700000000);
    expect(p.hosts).toEqual([
      { hostid: '10002', host: 'kxyz-tx-02', name: 'KXYZ backup transmitter' },
    ]);
    expect(p.manualClose).toBe(true);
    expect(p.triggerDescription).toMatch(/Reflected power/);
    expect(p.triggerUrl).toBe('https://docs.example.org/tx');
    expect(p.acknowledged).toBe(false);
    expect(p.suppressed).toBe(false);
    expect(p.tags).toEqual([{ tag: 'scope', value: 'performance' }]);
  });

  it('survives a missing trigger', () => {
    const p = normalizeProblem(problem, undefined);
    expect(p.hosts).toEqual([]);
    expect(p.manualClose).toBe(false);
    expect(p.triggerDescription).toBe(problem.name);
    expect(p.triggerUrl).toBeNull();
  });

  it('suppressed from the flag OR from suppression_data', () => {
    expect(normalizeProblem({ ...problem, suppressed: '1' }, trigger).suppressed).toBe(true);
    const viaData = normalizeProblem(
      { ...problem, suppression_data: [{ maintenanceid: '3', suppress_until: '1700003600' }] },
      trigger,
    );
    expect(viaData.suppressed).toBe(true);
    expect(viaData.suppressions).toEqual([{ maintenanceid: '3', until: 1700003600 }]);
    const manual = normalizeProblem(
      { ...problem, suppression_data: [{ maintenanceid: '0', suppress_until: '0' }] },
      trigger,
    );
    expect(manual.suppressions).toEqual([{ maintenanceid: null, until: null }]);
  });

  it('normalises acknowledges and the acknowledged flag', () => {
    const p = normalizeProblem(
      {
        ...problem,
        acknowledged: '1',
        acknowledges: [
          {
            acknowledgeid: '1',
            userid: '2',
            eventid: '100002',
            clock: '1700000500',
            message: 'on it',
            action: '6',
            old_severity: '0',
            new_severity: '0',
            username: 'ben',
            name: 'Ben',
            surname: 'Ortiz',
          },
        ],
      },
      trigger,
    );
    expect(p.acknowledged).toBe(true);
    expect(p.acknowledges[0]?.displayName).toBe('Ben Ortiz');
    expect(p.acknowledges[0]?.message).toBe('on it');
  });
});

describe('normalizeEvent + linkRecoveryEvents', () => {
  const problemEvent: ZbxEvent = {
    eventid: '100901',
    source: '0',
    object: '0',
    objectid: '500901',
    clock: '1700000000',
    ns: '0',
    value: '1',
    acknowledged: '0',
    severity: '4',
    name: 'Edge router is unreachable',
    r_eventid: '100902',
    hosts: [{ hostid: '10025', host: 'edge-rtr-01', name: 'Edge router' }],
  };
  const recoveryEvent: ZbxEvent = {
    ...problemEvent,
    eventid: '100902',
    clock: '1700002700',
    value: '0',
    severity: '0',
    r_eventid: '0',
  };

  /**
   * The triggerid is what makes a `tr_events.php` link possible for an event
   * that problem.get will never return. Reading `objectid` without checking
   * `object` would hand the link builder an item or service id instead.
   */
  it('takes the triggerid from objectid for a trigger event', () => {
    expect(normalizeEvent(problemEvent).triggerid).toBe('500901');
    expect(normalizeEvent(recoveryEvent).triggerid).toBe('500901');
  });

  it('leaves triggerid null when the event is not about a trigger', () => {
    // object 4 is an LLD rule; its objectid is not a triggerid.
    expect(normalizeEvent({ ...problemEvent, object: '4' }).triggerid).toBeNull();
  });

  it('leaves triggerid null when Zabbix reports no object id', () => {
    expect(normalizeEvent({ ...problemEvent, objectid: '0' }).triggerid).toBeNull();
    expect(normalizeEvent({ ...problemEvent, objectid: '' }).triggerid).toBeNull();
  });

  it('kind from value; problemEventid null by default', () => {
    expect(normalizeEvent(problemEvent).kind).toBe('problem');
    expect(normalizeEvent(recoveryEvent).kind).toBe('recovery');
    expect(normalizeEvent(recoveryEvent).problemEventid).toBeNull();
    expect(normalizeEvent(problemEvent).hosts[0]?.host).toBe('edge-rtr-01');
  });

  it('links recovery events to their problem when both are in the batch', () => {
    const raw = [recoveryEvent, problemEvent];
    const linked = linkRecoveryEvents(raw, raw.map(normalizeEvent));
    expect(linked.find((e) => e.eventid === '100902')?.problemEventid).toBe('100901');
    expect(linked.find((e) => e.eventid === '100901')?.problemEventid).toBeNull();
    // unlinked recovery stays null
    const alone = linkRecoveryEvents([recoveryEvent], [normalizeEvent(recoveryEvent)]);
    expect(alone[0]?.problemEventid).toBeNull();
  });
});

describe('items, trends, users, maintenance, session', () => {
  it('normalizeItem clamps value_type and maps fields', () => {
    const i = normalizeItem({
      itemid: '1000101',
      hostid: '10001',
      name: 'Forward power',
      key_: 'tx.forward.power',
      lastvalue: '3400',
      lastclock: '1700000000',
      units: 'W',
      value_type: '0',
      tags: [{ tag: 'component', value: 'transmitter' }],
    });
    expect(i).toMatchObject({
      itemid: '1000101',
      hostid: '10001',
      key: 'tx.forward.power',
      lastValue: '3400',
      lastClock: 1700000000,
      units: 'W',
      valueType: 0,
    });
    expect(
      normalizeItem({
        itemid: '1',
        name: 'x',
        lastvalue: '',
        lastclock: '',
        units: '',
        value_type: '3',
      }).valueType,
    ).toBe(3);
    expect(
      normalizeItem({
        itemid: '1',
        name: 'x',
        lastvalue: '',
        lastclock: '',
        units: '',
        value_type: '9',
      }).valueType,
    ).toBe(0);
    expect(
      normalizeItem({
        itemid: '1',
        name: 'x',
        lastvalue: '',
        lastclock: '',
        units: '',
        value_type: '9',
      }).hostid,
    ).toBeNull();
  });

  it('normalizeTrend', () => {
    expect(
      normalizeTrend({
        itemid: '1',
        clock: '3600',
        num: '6',
        value_min: '0',
        value_avg: '0.5',
        value_max: '1',
      }),
    ).toEqual({
      clock: 3600,
      num: 6,
      min: 0,
      avg: 0.5,
      max: 1,
    });
  });

  it('normalizeUser display name fallbacks', () => {
    expect(
      normalizeUser({ userid: '3', username: 'chidi', name: 'Chidi', surname: 'Okoro' })
        .displayName,
    ).toBe('Chidi Okoro');
    expect(
      normalizeUser({ userid: '3', username: 'chidi', name: '', surname: '' }).displayName,
    ).toBe('chidi');
  });

  it('normalizeMaintenance', () => {
    expect(
      normalizeMaintenance({
        maintenanceid: '4',
        name: 'n',
        active_since: '10',
        active_till: '20',
      }),
    ).toEqual({
      maintenanceid: '4',
      name: 'n',
      activeSince: 10,
      activeTill: 20,
    });
  });

  it('normalizeSession types 1|2|3 with fallback, roleid null when empty', () => {
    const login = {
      sessionid: 's',
      userid: '1',
      username: 'ada',
      name: 'Ada',
      surname: 'Dawson',
      roleid: '2',
      type: '2',
    };
    const s = normalizeSession(login, 'https://zabbix.example.com', '7.0.9');
    expect(s).toMatchObject({
      server: 'https://zabbix.example.com',
      sessionid: 's',
      displayName: 'Ada Dawson',
      roleid: '2',
      type: 2,
      apiVersion: '7.0.9',
    });
    expect(normalizeSession({ ...login, type: '3' }, 'x', 'v').type).toBe(3);
    expect(normalizeSession({ ...login, type: '7' }, 'x', 'v').type).toBe(1);
    expect(normalizeSession({ ...login, roleid: '' }, 'x', 'v').roleid).toBeNull();
  });
});
