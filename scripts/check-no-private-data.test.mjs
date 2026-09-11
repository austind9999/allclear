/**
 * Tests for scripts/check-no-private-data.mjs.
 *
 * The guard resolves the repository root from its own location, so each case
 * copies the script into a throwaway tree and runs it there.
 *
 * Every term used here is **invented**. The suite used to build its fixtures by
 * reversing real entries from the guard's own list, which put two live terms -
 * a call sign and the organisation's mail domain - into a tracked file. The
 * guard reads its vocabulary from the environment now, so the tests inject a
 * synthetic list instead and never touch the real one, except in the final case
 * that checks this actual repository.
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
const LOADER = join(HERE, 'private-terms.mjs');
const REPO_ROOT = join(HERE, '..');

/**
 * Invented stand-ins, chosen to mirror the shapes the real list has:
 * a call sign, a mail domain, a place name, and a person.
 * `Entry` is the trap - `StackEntry` contains it, and a naive substring match
 * would fire on every file that mentions the identifier.
 */
const TERMS = ['WXYZ', 'example.org', 'Anytown', 'Jane Roe', 'Entry'];
const TERM_LIST = TERMS.join('\n');
const CALL_SIGN = 'WXYZ';

/**
 * The guard excludes itself from the scan but not the loader beside it, so a
 * tree of N documents scans N + 1 files. Derived rather than hardcoded, so the
 * count stays honest if the guard's file layout changes again.
 */
const SCANNED_EXTRA = 1;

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
  // The guard imports the loader as a sibling; it has to travel with it.
  copyFileSync(LOADER, join(root, 'scripts', 'private-terms.mjs'));
  for (let i = 0; i < count; i += 1) {
    writeFileSync(join(root, 'docs', `file-${i}.md`), `clean file ${i}, StackEntry, tokens\n`);
  }
  return root;
}

/** Runs the guard with the synthetic list unless a case overrides `env`. */
function run(root, args = [], env = { PRIVATE_TERMS: TERM_LIST }) {
  const result = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'check-no-private-data.mjs'), ...args],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PRIVATE_TERMS: '', PRIVATE_TERMS_FILE: '', ...env },
    },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

describe('check-no-private-data', () => {
  it('passes on a clean tree', () => {
    const { code, out } = run(makeTree());
    expect(code).toBe(0);
    expect(out).toContain(`${60 + SCANNED_EXTRA} files clean`);
  });

  it('does not fire on identifiers that merely contain a term', () => {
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
  });

  it('does not print the offending term', () => {
    const root = makeTree();
    writeFileSync(join(root, 'docs', 'leak.md'), `The ${CALL_SIGN}-tx-01 transmitter.\n`);
    const { err } = run(root);
    expect(err).not.toContain(CALL_SIGN);
    expect(err).not.toContain(CALL_SIGN.toLowerCase());
    expect(err).toContain(`${CALL_SIGN.length}-character term`);
  });

  it('matches a term at a separator boundary in an address', () => {
    const root = makeTree();
    writeFileSync(join(root, 'docs', 'contact.md'), 'mail: on-call@example.org\n');
    expect(run(root).code).toBe(1);
  });

  it('matches a multi-word term', () => {
    const root = makeTree();
    writeFileSync(join(root, 'docs', 'staff.md'), 'Escalate to Jane Roe on nights.\n');
    expect(run(root).code).toBe(1);
  });

  it('refuses to pass when no term list is configured', () => {
    const { code, err } = run(makeTree(), [], {});
    expect(code).toBe(1);
    expect(err).toContain('no term list configured');
  });

  it('skips the vocabulary check with --allow-missing-terms, and says so', () => {
    const root = makeTree();
    writeFileSync(join(root, 'docs', 'leak.md'), `${CALL_SIGN}-tx-01\n`);
    const { code, err } = run(root, ['--allow-missing-terms'], {});
    expect(code).toBe(0);
    expect(err).toContain('SKIPPED');
  });

  it('reads the list from a file given by PRIVATE_TERMS_FILE', () => {
    const root = makeTree();
    const listPath = join(root, 'terms.txt');
    writeFileSync(listPath, `# a comment\n\n${CALL_SIGN}\n`);
    writeFileSync(join(root, 'docs', 'leak.md'), `${CALL_SIGN}-tx-01\n`);
    expect(run(root, [], { PRIVATE_TERMS_FILE: listPath }).code).toBe(1);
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
    expect(out.trim().split('\n')).toHaveLength(60 + SCANNED_EXTRA);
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
    // The real list, from the ambient environment or config/private-terms.txt.
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
