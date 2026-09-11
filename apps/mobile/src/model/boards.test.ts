import { describe, expect, it } from 'vitest';
import boardsExample from '../../../../config/boards.example.json';
import {
  assignBoards,
  boardId,
  boardsPerGroup,
  newBoard,
  parseBoardsFile,
  safeRegex,
  serializeBoards,
} from './boards';
import { DEFAULT_KINDS } from './kinds';
import { mkBoard, mkGroup, mkHost, must } from './testing';
import type { Board } from './types';
import { UNASSIGNED_BOARD_ID } from './types';

const boards: Board[] = [
  mkBoard({ id: 'kxyz', name: 'KXYZ', groups: ['KXYZ'], pattern: 'kxyz', air: true }),
  mkBoard({ id: 'kqrs', name: 'KQRS', groups: ['KQRS', 'Shared site'], air: true }),
  mkBoard({
    id: 'network',
    name: 'Network',
    groups: ['Network', 'Shared site'],
    kinds: ['Routers & WAN', 'Switches'],
  }),
  mkBoard({ id: 'power', name: 'Power', groups: ['UPS'], kinds: ['Power & environment'] }),
];

const assign = (hosts: ReturnType<typeof mkHost>[], b = boards) =>
  assignBoards(hosts, b, DEFAULT_KINDS);

describe('assignBoards', () => {
  it('assigns by host group', () => {
    const h = mkHost({ hostid: 'h1', name: 'kqrs-tx-01', groups: ['KQRS'] });
    expect(assign([h]).get('h1')).toEqual({ boardId: 'kqrs', byPattern: false });
  });

  it('the FIRST board listing a shared group wins', () => {
    const h = mkHost({ hostid: 'h1', name: 'shared-01', groups: ['Shared site'] });
    expect(assign([h]).get('h1')?.boardId).toBe('kqrs');
  });

  it('assigns by kind membership', () => {
    const rtr = mkHost({
      hostid: 'h1',
      name: 'core-rtr-01',
      groups: ['Misc'],
      templates: ['Generic by SNMP'],
    });
    const ups = mkHost({
      hostid: 'h2',
      name: 'ups-studio-a',
      groups: ['Facilities'],
      templates: ['APC Smart-UPS by SNMP'],
    });
    const map = assign([rtr, ups]);
    expect(map.get('h1')?.boardId).toBe('network');
    expect(map.get('h2')?.boardId).toBe('power');
  });

  it('takes the earliest board across group and kind matches', () => {
    // kind says "network" (index 2), group says "kqrs" (index 1) → kqrs
    const h1 = mkHost({
      hostid: 'h1',
      name: 'core-sw-09',
      groups: ['KQRS'],
      templates: ['Cisco IOS by SNMP'],
    });
    // group says "power" (index 3), kind says "network" (index 2) → network
    const h2 = mkHost({
      hostid: 'h2',
      name: 'core-sw-10',
      groups: ['UPS'],
      templates: ['Cisco IOS by SNMP'],
    });
    const map = assign([h1, h2]);
    expect(map.get('h1')?.boardId).toBe('kqrs');
    expect(map.get('h2')?.boardId).toBe('network');
  });

  it('a host matching a LATER board by group and an EARLIER board by pattern goes to the later board', () => {
    const h = mkHost({ hostid: 'h1', name: 'kxyz-sw-02', groups: ['Network'], templates: [] });
    expect(assign([h]).get('h1')).toEqual({ boardId: 'network', byPattern: false });
  });

  it('falls back to the first matching name pattern and records byPattern', () => {
    const h = mkHost({ hostid: 'h1', name: 'KXYZ-stl-01', groups: ['Misc'], templates: [] });
    expect(assign([h]).get('h1')).toEqual({ boardId: 'kxyz', byPattern: true });
  });

  it('invalid or blank patterns never match', () => {
    const bad: Board[] = [
      mkBoard({ id: 'broken', pattern: '(' }),
      mkBoard({ id: 'blank', pattern: '  ' }),
      mkBoard({ id: 'ok', pattern: 'tx-' }),
    ];
    const h = mkHost({ hostid: 'h1', name: 'kxyz-tx-01', groups: [] });
    expect(assign([h], bad).get('h1')).toEqual({ boardId: 'ok', byPattern: true });
    expect(safeRegex('(')).toBeNull();
    expect(safeRegex('')).toBeNull();
    expect(safeRegex('tx')).toBeInstanceOf(RegExp);
  });

  it('sends hosts that match nothing to the Unassigned board', () => {
    const h = mkHost({
      hostid: 'h1',
      name: 'app-01',
      groups: ['Apps'],
      templates: ['Linux by Zabbix agent'],
    });
    expect(assign([h]).get('h1')).toEqual({ boardId: UNASSIGNED_BOARD_ID, byPattern: false });
  });

  it('returns one entry per host', () => {
    const hosts = [mkHost({ hostid: 'a' }), mkHost({ hostid: 'b' })];
    expect([...assign(hosts).keys()]).toEqual(['a', 'b']);
  });
});

describe('boardsPerGroup', () => {
  it('makes one off-air board per distinct group, sorted by name, with ids "g:<name>"', () => {
    const groups = [mkGroup('Network'), mkGroup('KXYZ'), mkGroup('Network'), mkGroup('UPS')];
    expect(boardsPerGroup(groups)).toEqual([
      { id: 'g:KXYZ', name: 'KXYZ', groups: ['KXYZ'], kinds: [], air: false },
      { id: 'g:Network', name: 'Network', groups: ['Network'], kinds: [], air: false },
      { id: 'g:UPS', name: 'UPS', groups: ['UPS'], kinds: [], air: false },
    ]);
    expect(boardsPerGroup([])).toEqual([]);
  });
});

describe('newBoard', () => {
  it('is empty, off air and named "New board" by default', () => {
    expect(newBoard('x1')).toEqual({
      id: 'x1',
      name: 'New board',
      groups: [],
      kinds: [],
      air: false,
    });
    expect(newBoard('x2', 'Studio A').name).toBe('Studio A');
  });
});

describe('parseBoardsFile / serializeBoards', () => {
  it('round-trips through the BoardsFile format', () => {
    const json = serializeBoards(boards);
    expect(json.endsWith('\n')).toBe(true);
    const file = JSON.parse(json) as Record<string, unknown>;
    expect(file.version).toBe(1);
    expect(file.$schema).toBe(boardsExample.$schema);
    expect(file.notes).toBe(boardsExample.notes);
    expect(parseBoardsFile(json)).toEqual(boards);
  });

  it('parses the shipped example file', () => {
    const parsed = parseBoardsFile(JSON.stringify(boardsExample));
    expect(parsed.map((b) => b.id)).toEqual([
      'kxyz',
      'kqrs',
      'streaming',
      'network',
      'servers',
      'power',
    ]);
    expect(must(parsed[0]).pattern).toBe('kxyz');
    expect(must(parsed[1]).pattern).toBe('kqrs');
    expect(must(parsed[2]).pattern).toBeUndefined();
  });

  it('accepts a bare array and fills defaults', () => {
    const parsed = parseBoardsFile(
      '[{"id":"a","name":"A"},{"id":"b","name":"B","pattern":"  ","air":true}]',
    );
    expect(parsed).toEqual([
      { id: 'a', name: 'A', groups: [], kinds: [], air: false },
      { id: 'b', name: 'B', groups: [], kinds: [], air: true },
    ]);
  });

  it('does not emit blank patterns', () => {
    const json = serializeBoards([mkBoard({ id: 'a', pattern: '' })]);
    expect(json).not.toContain('"pattern"');
  });

  it.each([
    ['not json', /not valid JSON/],
    ['"a string"', /array of boards/],
    ['{"version":2,"boards":[]}', /version 2/],
    ['[{"id":"a","name":"A"},{"id":"a","name":"B"}]', /Duplicate board id "a"/],
    ['[{"id":"","name":"A"}]', /"id" must be a non-empty string/],
    ['[{"id":"a","name":7}]', /"name" must be a string/],
    ['[{"id":"a","name":"A","groups":"KXYZ"}]', /"groups" must be an array of strings/],
    ['[{"id":"a","name":"A","kinds":[1]}]', /"kinds" must be an array of strings/],
    ['[{"id":"a","name":"A","pattern":3}]', /"pattern" must be a string/],
    ['[{"id":"a","name":"A","air":"yes"}]', /"air" must be true or false/],
    ['[42]', /Board 1: expected an object/],
  ])('rejects %s with a readable error', (json, message) => {
    expect(() => parseBoardsFile(json)).toThrow(message);
  });
});

describe('boardId', () => {
  it('is a stable, URL-safe slug plus a short hash', () => {
    const id = boardId('Studio A');
    expect(id).toMatch(/^studio-a-[a-z0-9]+$/);
    expect(boardId('Studio A')).toBe(id);
    expect(boardId('Studio B')).not.toBe(id);
  });

  it('strips accents and punctuation and never returns an empty slug', () => {
    expect(boardId('Émission & Régie!')).toMatch(/^emission-regie-[a-z0-9]+$/);
    expect(boardId('')).toMatch(/^board-[a-z0-9]+$/);
    expect(boardId('!!!')).toMatch(/^board-[a-z0-9]+$/);
  });

  it('caps very long names', () => {
    const id = boardId('a'.repeat(100));
    expect(id.length).toBeLessThan(40);
  });
});
