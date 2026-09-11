/**
 * Guard: the public repository must contain no organisation-specific data.
 * The forbidden strings are stored reversed so that this file itself does not
 * contain them (a plain grep over the repo stays clean).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = fileURLToPath(new URL('.', import.meta.url));
const pkg = join(here, '..');
const repo = join(pkg, '..', '..');
const SELF = fileURLToPath(import.meta.url);

const reverse = (s: string) => [...s].reverse().join('');

const FORBIDDEN = [
  'maertsaedI',
  'gro.maertsaedi',
  'USKW',
  'ZIVW',
  'NPCW',
  'VLCW',
  'JRKW',
  'WRKW',
  'VSKW',
  'KRNW',
  'BSCW',
  'XC432W',
  'yelpoC',
  'amraP',
  'tneK',
  'dnalevelC',
  'noskcida',
  'noskciD nitsuA',
  'narT sucraM',
  'najaratatN ayirP',
  'rofakO maS',
  'rehcsiF aneL',
  'eeL nadroJ',
  'syugmaerts',
  'ovikaN',
  'CT-DI',
  'CM-DI',
].map(reverse);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'coverage') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe('no organisation-specific data in the package', () => {
  const files = [
    ...walk(join(pkg, 'src')),
    ...walk(join(pkg, 'fixtures')),
    ...walk(join(pkg, 'test')),
    join(repo, 'config', 'boards.example.json'),
    join(repo, 'config', 'kinds.json'),
  ].filter((f) => f !== SELF);

  it('scans a meaningful set of files', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.endsWith('sample-hosts.json'))).toBe(true);
  });

  for (const file of files) {
    it(`${relative(repo, file).replace(/\\/g, '/')} is clean`, () => {
      const text = readFileSync(file, 'utf8').toLowerCase();
      const hits = FORBIDDEN.filter((needle) => text.includes(needle.toLowerCase()));
      expect(hits, `found ${hits.map(reverse).join(', ')} (shown reversed)`).toEqual([]);
    });
  }
});
