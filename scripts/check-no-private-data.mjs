#!/usr/bin/env node
/**
 * Guard: nothing in this repository may describe a real deployment.
 *
 * Two checks, over the whole checkout rather than a single package:
 *
 *   1. No file whose name matches `*.private.*` exists in the working tree.
 *      Those files are git-ignored, but an ignored file is one `git add -f`
 *      or one zip of the folder away from being published, so the repo should
 *      not hold one at all - keep deployment data outside the checkout.
 *   2. No publishable file contains an organisation-specific term (station call
 *      signs, place names, staff names, vendor account names).
 *
 * The vocabulary is NOT stored here. It is loaded at run time by
 * scripts/private-terms.mjs, which documents the sources. It used to be kept
 * in this file character-reversed, and duplicated in
 * packages/zabbix-client/test/no-private-data.test.ts; the two copies had
 * already drifted apart, leaving one term unguarded in the test. Both now read
 * the same list.
 *
 * Without a configured list this exits non-zero and checks nothing. A guard
 * that matches an empty list passes over any input while still printing
 * success, which is worse than no guard at all. Pass --allow-missing-terms to
 * downgrade that to a warning - for forks that have no access to the list, and
 * which therefore cannot run this check meaningfully.
 *
 *   node scripts/check-no-private-data.mjs          # exits 1 on any hit
 *   node scripts/check-no-private-data.mjs --list   # print the scanned files
 */
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { compileTermPatterns, loadPrivateTerms, redact } from './private-terms.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), '..');

/** Directories that never hold source we publish. */
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dev-dist',
  'build',
  'coverage',
  '.turbo',
]);

/**
 * Files whose bytes are not prose. Binaries would decode to noise, and the
 * lockfile is generated: its base64 integrity hashes produce random four-letter
 * runs that collide with call signs, so it is checked by name only.
 */
const SKIP_EXT =
  /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|jar|keystore|jks|p8|p12|mp4|mp3)$/i;
const SKIP_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']);

/** A scan that suddenly covers almost nothing is a broken guard, not a pass. */
const MIN_FILES = 50;

const isPrivateName = (name) => /\.private\./i.test(name);
const posix = (p) => p.split(sep).join('/');

/** Every file in the working tree, minus the directories above. */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    // lstat, not stat, and skip symlinks outright. `cap sync` writes
    // CapApp-SPM/symlinks/* pointing into gitignored node_modules, so stat()
    // throws ENOENT on any checkout that has not installed - which is how this
    // scan took CI down. Following links is wrong here anyway: a link's target
    // is either already inside this tree, or outside it and none of our
    // business to read.
    const st = lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function gitFiles(args) {
  const git = spawnSync('git', ['ls-files', '-z', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (git.status !== 0) return null;
  return git.stdout.split('\0').filter(Boolean);
}

/**
 * The publishable set: what git tracks, plus what is untracked but not ignored -
 * a new file is one `git add` from being tracked, so the guard should see it
 * before the commit rather than after. Ignored paths (node_modules, dist, the
 * `*.private.*` files) stay out; they get their own check. Falls back to a
 * filesystem walk outside a git checkout - a downloaded tarball, or a CI job
 * that only unpacks the sources.
 */
function publishableFiles() {
  const tracked = gitFiles([]);
  if (tracked === null || tracked.length === 0) return walk(REPO_ROOT);
  const untracked = gitFiles(['--others', '--exclude-standard']) ?? [];
  return [...new Set([...tracked, ...untracked])]
    .map((p) => join(REPO_ROOT, p))
    .filter((p) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false; // staged deletion, or a path git knows and the disk does not
      }
    });
}

function scannable(file) {
  const name = file.slice(file.lastIndexOf(sep) + 1);
  return file !== SELF && !SKIP_EXT.test(name) && !SKIP_FILES.has(name);
}

function main() {
  const listOnly = process.argv.includes('--list');
  const allowMissingTerms = process.argv.includes('--allow-missing-terms');

  const privateFiles = walk(REPO_ROOT)
    .filter((f) => isPrivateName(f.slice(f.lastIndexOf(sep) + 1)))
    .map((f) => posix(relative(REPO_ROOT, f)));

  const files = publishableFiles().filter(scannable);

  if (listOnly) {
    for (const f of files) console.log(posix(relative(REPO_ROOT, f)));
    return;
  }

  const loaded = loadPrivateTerms();
  if (loaded === null) {
    const how =
      'set PRIVATE_TERMS, or PRIVATE_TERMS_FILE, or create config/private-terms.txt ' +
      '(see config/private-terms.example.txt)';
    if (allowMissingTerms) {
      console.warn(
        `no-private-data: no term list configured - vocabulary check SKIPPED (${how}). ` +
          'Only the *.private.* check ran.',
      );
    } else {
      console.error(`no-private-data: no term list configured, refusing to pass - ${how}`);
      process.exitCode = 1;
      return;
    }
  }
  const patterns = loaded === null ? [] : compileTermPatterns(loaded.terms);

  const hits = [];
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, 'utf8').toLowerCase();
    } catch {
      continue; // unreadable or genuinely binary; nothing to check
    }
    const found = patterns.filter(({ re }) => re.test(text));
    if (found.length > 0) {
      hits.push({
        file: posix(relative(REPO_ROOT, file)),
        terms: found.map(({ term }) => redact(term)),
      });
    }
  }

  if (files.length < MIN_FILES) {
    console.error(
      `no-private-data: only ${files.length} file(s) scanned, expected at least ${MIN_FILES} - the file list looks wrong, refusing to pass`,
    );
    process.exitCode = 1;
    return;
  }

  for (const { file, terms } of hits) {
    console.error(`no-private-data: ${file} contains a forbidden ${terms.join(', ')}`);
  }
  for (const file of privateFiles) {
    console.error(
      `no-private-data: ${file} is deployment-specific data inside the checkout - keep it outside the repository`,
    );
  }

  if (hits.length > 0 || privateFiles.length > 0) {
    process.exitCode = 1;
    return;
  }

  const via = loaded === null ? 'vocabulary check skipped' : `${loaded.terms.length} terms`;
  console.log(
    `no-private-data: ${files.length} files clean (${via}), no *.private.* file in the working tree`,
  );
}

main();
