/**
 * Tests for scripts/check-no-private-data.mjs.
 *
 * The guard resolves the repository root from its own location, so each case
 * copies the script into a throwaway tree and runs it there. Forbidden terms
 * are built at runtime from reversed strings, exactly as the guard stores them,
 * so this test file stays clean under its own rule.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'check-no-private-data.mjs');
const REPO_ROOT = join(HERE, '..');

const reverse = (s) => [...s].reverse().join('');
/** 'USKW' reversed - a station call sign from the forbidden list. */
const CALL_SIGN = reverse('USKW');

const trees = [];

afterEach(() => {
  while (trees.length > 0) rmSync(trees.pop(), { recursive: true, force: true });
});

/** A tree with `count` clean files, the script in place, and no git checkout. */
function makeTree(count = 60) {
  const root = mkdtempSync(join(tmpdir(), 'allclear-guard-'));
  trees.push(root);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'docs'));
  copyFileSync(SCRIPT, join(root, 'scripts', 'check-no-private-data.mjs'));
  for (let i = 0; i < count; i += 1) {
    // `StackEntry` is the identifier that a naive substring match trips over.
    writeFileSync(join(root, 'docs', `file-${i}.md`), `clean file ${i}, StackEntry, tokens\n`);
  }
  return root;
}

function run(root, args = []) {
  const result = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'check-no-private-data.mjs'), ...args],
    { cwd: root, encoding: 'utf8' },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

describe('check-no-private-data', () => {
  it('passes on a clean tree', () => {
    const { code, out } = run(makeTree());
    expect(code).toBe(0);
    expect(out).toContain('60 files clean');
  });

  it('does not fire on identifiers that merely contain a place name', () => {
    const root = makeTree();
    writeFileSync(
      join(root, 'docs', 'code.md'),
      'export interface StackEntry { tokens: number }\n',
    );
    expect(run(root).code).toBe(0);
  });

  it('fails on an organisation-specific term and names the file', () => {
    const root = makeTree();
    writeFileSync(
      join(root, 'docs', 'leak.md'),
      `The ${CALL_SIGN}-tx-01 transmitter is off air.\n`,
    );
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain('docs/leak.md');
    expect(err).toContain(reverse(CALL_SIGN.toLowerCase()));
  });

  it('matches a term at a separator boundary in an address', () => {
    const root = makeTree();
    writeFileSync(join(root, 'docs', 'contact.md'), `mail: on-call@${reverse('gro.maertsaedi')}\n`);
    expect(run(root).code).toBe(1);
  });

  it('fails when a *.private.* file sits in the working tree', () => {
    const root = makeTree();
    writeFileSync(join(root, 'docs', 'boards.local.private.json'), '{}\n');
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain('boards.local.private.json');
    expect(err).toContain('keep it outside the repository');
  });

  it('refuses to pass when the file list collapses', () => {
    const { code, err } = run(makeTree(3));
    expect(code).toBe(1);
    expect(err).toContain('refusing to pass');
  });

  it('lists the scanned files with --list', () => {
    const { code, out } = run(makeTree(), ['--list']);
    expect(code).toBe(0);
    expect(out.trim().split('\n')).toHaveLength(60);
    expect(out).toContain('docs/file-0.md');
  });

  it('in a git checkout, scans untracked files but skips ignored ones', () => {
    const root = makeTree();
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (git('init', '-q').status !== 0) return; // no git on this machine; the walk covers it
    git('add', '-A');

    // Ignored: the guard must not read it (that is the *.private.* check's job).
    writeFileSync(join(root, '.gitignore'), 'ignored/\n');
    mkdirSync(join(root, 'ignored'));
    writeFileSync(join(root, 'ignored', 'notes.md'), `${CALL_SIGN}-tx-01\n`);
    expect(run(root).code).toBe(0);

    // Untracked but not ignored: one `git add` from being published, so it counts.
    writeFileSync(join(root, 'docs', 'draft.md'), `${CALL_SIGN}-tx-01\n`);
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain('docs/draft.md');
  });

  it('finds this repository clean', () => {
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
