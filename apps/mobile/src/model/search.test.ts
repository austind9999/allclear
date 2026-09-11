import { describe, expect, it } from 'vitest';
import { derive } from './derive';
import { searchHosts } from './search';
import { input, mkHost } from './testing';

const hosts = [
  mkHost({
    hostid: 'h1',
    host: 'kxyz-tx-01.example.net',
    name: 'kxyz-tx-01',
    groups: ['KXYZ'],
    templates: ['Nautel NV Series by SNMP'],
  }),
  mkHost({
    hostid: 'h2',
    name: 'core-sw-01',
    groups: ['Network'],
    templates: ['Cisco IOS by SNMP'],
  }),
  mkHost({
    hostid: 'h3',
    name: 'ups-studio-a',
    groups: ['Facilities'],
    templates: ['APC Smart-UPS by SNMP'],
  }),
];
const views = derive(input({ hosts })).hostViews;
const ids = (q: string, limit?: number) =>
  searchHosts(views, q, limit).results.map((v) => v.hostid);

describe('searchHosts', () => {
  it('matches the visible name, technical name, templates and group names', () => {
    expect(ids('tx-01')).toEqual(['h1']);
    expect(ids('example.net')).toEqual(['h1']);
    expect(ids('cisco')).toEqual(['h2']);
    expect(ids('facilities')).toEqual(['h3']);
  });

  it('is case-insensitive substring matching', () => {
    expect(ids('SNMP')).toEqual(['h1', 'h2', 'h3']);
    expect(ids('UPS')).toEqual(['h3']);
  });

  it('matches a query spanning fields', () => {
    expect(ids('kxyz-tx-01 nautel')).toEqual(['h1']);
  });

  it('returns nothing for a blank query', () => {
    expect(searchHosts(views, '   ')).toEqual({ results: [], total: 0 });
  });

  it('caps results at the limit but reports the total', () => {
    const many = Array.from({ length: 45 }, (_, i) =>
      mkHost({ hostid: `m${i}`, name: `kqrs-node-${i}` }),
    );
    const manyViews = derive(input({ hosts: many })).hostViews;
    const capped = searchHosts(manyViews, 'kqrs');
    expect(capped.results).toHaveLength(40);
    expect(capped.total).toBe(45);
    expect(searchHosts(manyViews, 'kqrs', 5).results.map((v) => v.hostid)).toEqual([
      'm0',
      'm1',
      'm2',
      'm3',
      'm4',
    ]);
  });

  it('reports zero for no match', () => {
    expect(searchHosts(views, 'zzz')).toEqual({ results: [], total: 0 });
  });
});
