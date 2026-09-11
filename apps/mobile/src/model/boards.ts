/**
 * Boards: assignment of hosts to user-defined boards, defaults, and the
 * boards JSON file format (import / export).
 */
import type { Host, HostGroup } from '@allclear/zabbix-client';
import boardsExample from '../../../../config/boards.example.json';
import type { CompiledKind } from './kinds';
import { kindOf, toCompiled } from './kinds';
import type { Board, BoardsFile, KindRule } from './types';
import { UNASSIGNED_BOARD_ID } from './types';

export interface BoardAssignment {
  boardId: string;
  byPattern: boolean;
}

/** Board rules indexed for O(groups per host) assignment. */
export interface PreparedBoards {
  ids: string[];
  /** group name -> index of the FIRST board listing it */
  firstByGroup: Map<string, number>;
  /** kind -> index of the FIRST board listing it */
  firstByKind: Map<string, number>;
  /** boards with a valid, non-blank name pattern, in board order */
  patterns: { index: number; re: RegExp }[];
}

/** Compile a user-supplied pattern case-insensitively; blank or invalid -> null (never matches). */
export function safeRegex(pattern: string | undefined | null): RegExp | null {
  if (typeof pattern !== 'string' || pattern.trim() === '') return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

export function prepareBoards(boards: Board[]): PreparedBoards {
  const prepared: PreparedBoards = {
    ids: boards.map((b) => b.id),
    firstByGroup: new Map(),
    firstByKind: new Map(),
    patterns: [],
  };
  boards.forEach((board, index) => {
    for (const g of board.groups) {
      if (!prepared.firstByGroup.has(g)) prepared.firstByGroup.set(g, index);
    }
    for (const k of board.kinds) {
      if (!prepared.firstByKind.has(k)) prepared.firstByKind.set(k, index);
    }
    const re = safeRegex(board.pattern);
    if (re) prepared.patterns.push({ index, re });
  });
  return prepared;
}

/**
 * Assign one host given its already-computed kind. Rules, in order:
 *  1. the FIRST board whose `groups` intersect the host's groups or whose
 *     `kinds` include the host's kind;
 *  2. otherwise the FIRST board whose `pattern` matches the host's visible or
 *     technical name (case-insensitive; invalid patterns never match);
 *  3. otherwise UNASSIGNED_BOARD_ID.
 */
export function assignHost(
  host: Pick<Host, 'name' | 'host' | 'groups'>,
  kind: string,
  prepared: PreparedBoards,
): BoardAssignment {
  let best = prepared.firstByKind.get(kind) ?? Number.POSITIVE_INFINITY;
  for (const g of host.groups) {
    const i = prepared.firstByGroup.get(g.name);
    if (i !== undefined && i < best) best = i;
  }
  if (best !== Number.POSITIVE_INFINITY) {
    return { boardId: prepared.ids[best] ?? UNASSIGNED_BOARD_ID, byPattern: false };
  }
  for (const p of prepared.patterns) {
    if (p.re.test(host.name) || (host.host !== host.name && p.re.test(host.host))) {
      return { boardId: prepared.ids[p.index] ?? UNASSIGNED_BOARD_ID, byPattern: true };
    }
  }
  return { boardId: UNASSIGNED_BOARD_ID, byPattern: false };
}

/**
 * hostid -> board. Rules, in order:
 *  1. the FIRST board whose `groups` intersect the host's groups or whose
 *     `kinds` include the host's kind;
 *  2. otherwise the FIRST board whose `pattern` matches the host name
 *     (case-insensitive; invalid patterns never match);
 *  3. otherwise UNASSIGNED_BOARD_ID.
 */
export function assignBoards(
  hosts: Host[],
  boards: Board[],
  kinds: KindRule[] | CompiledKind[],
): Map<string, BoardAssignment> {
  const compiled = toCompiled(kinds);
  const prepared = prepareBoards(boards);
  const out = new Map<string, BoardAssignment>();
  for (const host of hosts) {
    out.set(host.hostid, assignHost(host, kindOf(host, compiled), prepared));
  }
  return out;
}

// ───────────────────────────── defaults ─────────────────────────────

/** Fresh-install default: one board per host group, none on air, ids "g:<name>", sorted by name. */
export function boardsPerGroup(groups: HostGroup[]): Board[] {
  const names = [...new Set(groups.map((g) => g.name))].sort((a, b) => a.localeCompare(b));
  return names.map((name) => ({ id: `g:${name}`, name, groups: [name], kinds: [], air: false }));
}

export function newBoard(id: string, name = 'New board'): Board {
  return { id, name, groups: [], kinds: [], air: false };
}

// ───────────────────────────── file format ─────────────────────────────

const BOARDS_SCHEMA = boardsExample.$schema;
const BOARDS_NOTES = boardsExample.notes;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function parseBoard(raw: unknown, index: number): Board {
  const where = (name?: string): string =>
    `Board ${index + 1}${typeof name === 'string' && name ? ` ("${name}")` : ''}`;
  if (!isRecord(raw)) throw new Error(`${where()}: expected an object`);
  const name = raw.name;
  if (typeof raw.id !== 'string' || raw.id.trim() === '') {
    throw new Error(
      `${where(typeof name === 'string' ? name : undefined)}: "id" must be a non-empty string`,
    );
  }
  if (typeof name !== 'string') throw new Error(`${where()}: "name" must be a string`);
  const groups = raw.groups ?? [];
  if (!isStringArray(groups))
    throw new Error(`${where(name)}: "groups" must be an array of strings`);
  const kinds = raw.kinds ?? [];
  if (!isStringArray(kinds)) throw new Error(`${where(name)}: "kinds" must be an array of strings`);
  const pattern = raw.pattern ?? undefined;
  if (pattern !== undefined && typeof pattern !== 'string') {
    throw new Error(`${where(name)}: "pattern" must be a string`);
  }
  const air = raw.air ?? false;
  if (typeof air !== 'boolean') throw new Error(`${where(name)}: "air" must be true or false`);
  const board: Board = { id: raw.id, name, groups: [...groups], kinds: [...kinds], air };
  if (pattern !== undefined && pattern.trim() !== '') board.pattern = pattern;
  return board;
}

/** Parse + validate a boards JSON file (BoardsFile or a bare Board[]); throws with a readable message. */
export function parseBoardsFile(json: string): Board[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `Boards file is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let rawBoards: unknown;
  if (Array.isArray(data)) {
    rawBoards = data;
  } else if (isRecord(data)) {
    if (data.version !== undefined && data.version !== 1) {
      throw new Error(`Unsupported boards file version ${String(data.version)} (expected 1)`);
    }
    rawBoards = data.boards;
  }
  if (!Array.isArray(rawBoards)) {
    throw new Error('Boards file must be an array of boards or an object with a "boards" array');
  }
  const boards = rawBoards.map(parseBoard);
  const seen = new Set<string>();
  for (const b of boards) {
    if (seen.has(b.id)) throw new Error(`Duplicate board id "${b.id}"`);
    seen.add(b.id);
  }
  return boards;
}

/** Pretty-printed BoardsFile JSON (version 1, with the notes line from boards.example.json). */
export function serializeBoards(boards: Board[]): string {
  const file: BoardsFile = {
    $schema: BOARDS_SCHEMA,
    version: 1,
    boards: boards.map((b) => {
      const out: Board = {
        id: b.id,
        name: b.name,
        groups: [...b.groups],
        kinds: [...b.kinds],
        air: b.air,
      };
      if (typeof b.pattern === 'string' && b.pattern.trim() !== '') out.pattern = b.pattern;
      return out;
    }),
    notes: BOARDS_NOTES,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** FNV-1a 32-bit, base36 - short and stable. */
function shortHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** Stable, URL-safe id for a new board: "<slug>-<hash>". */
export function boardId(seed: string): string {
  const slug = seed
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '');
  return `${slug || 'board'}-${shortHash(seed)}`;
}
