/**
 * kinds.json read/write.
 *
 * The device vocabulary is user data, not a hard-code (README "Boards & kinds":
 * *"Make this list a user-editable JSON too (kinds.json), with these as
 * defaults - the broadcast vocabulary is a default, not a hard-code"*), so the
 * app has to be able to export the rules, take an edited file back, and tell
 * the user precisely what is wrong with a bad one.
 *
 * Same shape as model/boards.ts does for boards: a lenient reader (a bare
 * array or a KindsFile object) and a pretty-printed writer.
 */
import type { KindRule, KindsFile } from '@/model/types';
import kindsExample from '../../../../config/kinds.json';

export const KINDS_FILENAME = 'kinds.json';

const KINDS_SCHEMA: string = kindsExample.$schema;
const KINDS_NOTES: string = kindsExample.notes;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseKindRule(raw: unknown, index: number): KindRule {
  const where = (kind?: string): string =>
    `Rule ${index + 1}${typeof kind === 'string' && kind ? ` ("${kind}")` : ''}`;
  if (!isRecord(raw)) throw new Error(`${where()}: expected an object`);
  const kind = raw.kind;
  if (typeof kind !== 'string' || kind.trim() === '') {
    throw new Error(`${where()}: "kind" must be a non-empty string`);
  }
  const pattern = raw.pattern;
  if (typeof pattern !== 'string' || pattern.trim() === '') {
    // A blank pattern would match every host, so it is a mistake, not a default.
    throw new Error(`${where(kind)}: "pattern" must be a non-empty regular expression`);
  }
  try {
    new RegExp(pattern, 'i');
  } catch (err) {
    throw new Error(
      `${where(kind)}: ${err instanceof Error ? err.message : 'invalid regular expression'}`,
    );
  }
  return { kind, pattern };
}

/** Parse + validate a kinds JSON file (KindsFile or a bare KindRule[]); throws with a readable message. */
export function parseKindsFile(json: string): KindRule[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `Kinds file is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let rawKinds: unknown;
  if (Array.isArray(data)) {
    rawKinds = data;
  } else if (isRecord(data)) {
    if (data.version !== undefined && data.version !== 1) {
      throw new Error(`Unsupported kinds file version ${String(data.version)} (expected 1)`);
    }
    rawKinds = data.kinds;
  }
  if (!Array.isArray(rawKinds)) {
    throw new Error('Kinds file must be an array of rules or an object with a "kinds" array');
  }
  const kinds = rawKinds.map(parseKindRule);
  // An empty list would silently fall back to the defaults on the next launch.
  if (kinds.length === 0) throw new Error('Kinds file has no rules');
  const seen = new Set<string>();
  for (const rule of kinds) {
    if (seen.has(rule.kind)) throw new Error(`Duplicate kind "${rule.kind}"`);
    seen.add(rule.kind);
  }
  return kinds;
}

/** Pretty-printed KindsFile JSON (version 1, with the notes line from config/kinds.json). */
export function serializeKinds(kinds: KindRule[]): string {
  const file: KindsFile = {
    $schema: KINDS_SCHEMA,
    version: 1,
    kinds: kinds.map((r) => ({ kind: r.kind, pattern: r.pattern })),
    notes: KINDS_NOTES,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}
