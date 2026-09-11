import { describe, expect, it } from 'vitest';
import { DEFAULT_KINDS, compileKinds, kindHaystack, kindOf, kindOrder } from './kinds';
import { mkHost } from './testing';
import { OTHER_KIND } from './types';

describe('DEFAULT_KINDS', () => {
  it('loads the shipped rules from config/kinds.json in file order', () => {
    expect(DEFAULT_KINDS).toHaveLength(10);
    expect(DEFAULT_KINDS[0]?.kind).toBe('Transmitters');
    expect(DEFAULT_KINDS[9]?.kind).toBe('Ping-only devices');
    // every shipped pattern is a valid regex
    expect(compileKinds(DEFAULT_KINDS)).toHaveLength(10);
  });
});

describe('kindOf with the default rules', () => {
  const cases: [name: string, templates: string[], expected: string][] = [
    ['kxyz-tx-01', ['Nautel NV Series by SNMP'], 'Transmitters'],
    ['kqrs-tx-01', ['Generic by SNMP', 'Transmitter status'], 'Transmitters'],
    ['kxyz-mon-01', ['Inovonics INOmini by SNMP'], 'Monitoring & remote control'],
    ['ups-studio-a', ['Generic by SNMP'], 'Power & environment'],
    ['env-01', ['APC Smart-UPS by SNMP'], 'Power & environment'],
    ['kxyz-stl-01', ['Generic by SNMP'], 'STL & audio transport'],
    ['audio-node-1', ['Livewire xNode by SNMP'], 'STL & audio transport'],
    ['core-rtr-01', ['Generic by SNMP'], 'Routers & WAN'],
    ['fw-01', ['PFSense by SNMP'], 'Routers & WAN'],
    ['core-sw-01', ['Cisco IOS by SNMP'], 'Switches'],
    ['nas-01', ['Synology DiskStation by SNMP'], 'Storage'],
    ['app-01', ['Linux by Zabbix agent'], 'Servers & applications'],
    ['dc-01', ['Windows by Zabbix agent active'], 'Servers & applications'],
    ['mfp-lobby', ['Xerox printer by SNMP'], 'Printers & copiers'],
    ['cam-lobby', ['ICMP Ping'], 'Ping-only devices'],
    ['mystery-01', ['Custom template'], OTHER_KIND],
    ['bare-01', [], OTHER_KIND],
  ];

  it.each(cases)('%s %j → %s', (name, templates, expected) => {
    expect(kindOf(mkHost({ name, templates }), DEFAULT_KINDS)).toBe(expected);
  });

  it('is decided by rule order, not by template order', () => {
    const host = mkHost({
      name: 'kxyz-tx-01',
      templates: ['Linux by Zabbix agent', 'Nautel NV Series'],
    });
    expect(kindOf(host, DEFAULT_KINDS)).toBe('Transmitters');
  });

  it('is case-insensitive', () => {
    expect(kindOf(mkHost({ name: 'x', templates: ['NAUTEL'] }), DEFAULT_KINDS)).toBe(
      'Transmitters',
    );
  });

  it('matches on the visible name when the technical name differs', () => {
    const host = mkHost({ host: '10.0.0.9', name: 'ups-rack-2', templates: [] });
    expect(kindHaystack(host)).toBe('ups-rack-2 10.0.0.9 ');
    expect(kindOf(host, DEFAULT_KINDS)).toBe('Power & environment');
  });

  it('matches on the technical name when the visible name is prose', () => {
    // 'Edge router' + 'Cisco IOS by SNMP' alone would fall through to Switches.
    const host = mkHost({
      host: 'edge-rtr-01',
      name: 'Edge router',
      templates: ['Cisco IOS by SNMP'],
    });
    expect(kindHaystack(host)).toBe('Edge router edge-rtr-01 Cisco IOS by SNMP');
    expect(kindOf(host, DEFAULT_KINDS)).toBe('Routers & WAN');
  });

  it('fires the technical-name-only default rules', () => {
    const cases: [host: string, name: string, templates: string[], expected: string][] = [
      ['kxyz-stl-tx', 'KXYZ studio link', ['Generic by SNMP'], 'STL & audio transport'],
      ['dist-swx-04', 'Distribution stack 4', ['Generic by SNMP'], 'Switches'],
      ['rack-ups2', 'Rack battery backup', ['Generic by SNMP'], 'Power & environment'],
    ];
    for (const [host, name, templates, expected] of cases) {
      expect(kindOf(mkHost({ host, name, templates }), DEFAULT_KINDS)).toBe(expected);
    }
  });

  it('lists the technical name once when it doubles as the visible name', () => {
    expect(kindHaystack(mkHost({ host: 'core-sw-01', templates: ['Cisco IOS'] }))).toBe(
      'core-sw-01 Cisco IOS',
    );
    expect(kindHaystack(mkHost({ host: 'core-sw-01', name: '', templates: [] }))).toBe(
      'core-sw-01 ',
    );
  });
});

describe('compileKinds / kindOf with user rules', () => {
  it('skips invalid and blank patterns instead of throwing', () => {
    const rules = [
      { kind: 'Broken', pattern: '(' },
      { kind: 'Everything', pattern: '   ' },
      { kind: 'Transmitters', pattern: 'tx-' },
    ];
    const compiled = compileKinds(rules);
    expect(compiled.map((c) => c.kind)).toEqual(['Transmitters']);
    expect(kindOf(mkHost({ name: 'kxyz-tx-01' }), rules)).toBe('Transmitters');
    expect(kindOf(mkHost({ name: 'core-sw-01' }), rules)).toBe(OTHER_KIND);
  });

  it('accepts pre-compiled rules', () => {
    const compiled = compileKinds([{ kind: 'Switches', pattern: 'sw-' }]);
    expect(kindOf(mkHost({ name: 'core-sw-01' }), compiled)).toBe('Switches');
  });

  it('returns Other when there are no rules', () => {
    expect(kindOf(mkHost({ name: 'anything' }), [])).toBe(OTHER_KIND);
  });
});

describe('kindOrder', () => {
  it('is rule order plus Other, with repeated kinds listed once', () => {
    const rules = [
      { kind: 'B', pattern: 'b' },
      { kind: 'A', pattern: 'a' },
      { kind: 'B', pattern: 'bb' },
    ];
    expect(kindOrder(rules)).toEqual(['B', 'A', OTHER_KIND]);
    expect(kindOrder([])).toEqual([OTHER_KIND]);
  });

  it('puts Other last for the shipped rules', () => {
    const order = kindOrder(DEFAULT_KINDS);
    expect(order).toHaveLength(11);
    expect(order[0]).toBe('Transmitters');
    expect(order[10]).toBe(OTHER_KIND);
  });
});
