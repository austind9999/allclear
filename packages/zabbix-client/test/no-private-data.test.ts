/**
 * Guard: the public repository must contain no organisation-specific data.
 *
 * This is the package-level version. `scripts/check-no-private-data.mjs` is the
 * repository-wide one and is what CI runs first.
 *
 * The vocabulary is not stored here. Both guards load it through
 * `scripts/private-terms.mjs`, which documents the sources. It used to be
 * inlined in each file character-reversed, and the two copies had already
 * drifted: this file's list carried a typo in one staff name, so that name was
 * silently unguarded here while the script still caught it. One list removes
 * that whole class of failure.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compileTermPatterns, loadPrivateTerms, redact } from '../../../scripts/private-terms.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const pkg = join(here, '..');
const repo = join(pkg, '..', '..');
const SELF = fileURLToPath(import.meta.url);

const loaded = loadPrivateTerms();
const patterns = loaded === null ? [] : compileTermPatterns(loaded.terms);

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

  /**
   * An empty list would make every case below pass while still reporting
   * success. When no list is configured the per-file cases are skipped rather
   * than run vacuously, so the output says so. The repository-wide guard in
   * scripts/check-no-private-data.mjs is the enforcing one and reports the
   * same condition; this suite does not need to duplicate that failure.
   */
  const withTerms = loaded === null ? it.skip : it;

  for (const file of files) {
    withTerms(`${relative(repo, file).replace(/\\/g, '/')} is clean`, () => {
      const text = readFileSync(file, 'utf8').toLowerCase();
      const hits = patterns.filter(({ re }) => re.test(text));
      // Report length only; the terms must not reach CI logs.
      expect(
        hits.map(({ term }) => redact(term)),
        'forbidden term present',
      ).toEqual([]);
    });
  }
});
