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
 * The forbidden strings are stored reversed so that this file itself does not
 * contain them; a plain grep over the repository stays clean. The same list is
 * enforced per-file by packages/zabbix-client/test/no-private-data.test.ts -
 * this script is the repository-wide version and is what CI runs, so it also
 * covers docs, README, scripts, workflows and the app source.
 *
 *   node scripts/check-no-private-data.mjs          # exits 1 on any hit
 *   node scripts/check-no-private-data.mjs --list   # print the scanned files
 */
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), '..');

const reverse = (s) => [...s].reverse().join('');

/** Organisation-specific vocabulary, stored reversed. */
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
  'najarataN ayirP',
  'rofakO maS',
  'rehcsiF aneL',
  'eeL nadroJ',
  'syugmaerts',
  'ovikaN',
  'CT-DI',
  'CM-DI',
].map((s) => reverse(s).toLowerCase());

/**
 * Match a term only when it is not glued to other letters or digits, so that a
 * four-letter place name does not fire on an identifier that merely contains
 * it (`StackEntry` swallows one of the terms as a substring). Separators such
 * as `-`, `.`, `_` and `@` still count as boundaries, which is how the terms
 * appear in real host names and addresses (`wxyz-tx-01`, `name@example.org`).
 */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = FORBIDDEN.map((term) => ({
  term,
  re: new RegExp(`(?<![a-z0-9])${escapeRe(term)}(?![a-z0-9])`),
}));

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
    if (statSync(full).isDirectory()) walk(full, out);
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

  const privateFiles = walk(REPO_ROOT)
    .filter((f) => isPrivateName(f.slice(f.lastIndexOf(sep) + 1)))
    .map((f) => posix(relative(REPO_ROOT, f)));

  const files = publishableFiles().filter(scannable);

  if (listOnly) {
    for (const f of files) console.log(posix(relative(REPO_ROOT, f)));
    return;
  }

  const hits = [];
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, 'utf8').toLowerCase();
    } catch {
      continue; // unreadable or genuinely binary; nothing to check
    }
    const found = PATTERNS.filter(({ re }) => re.test(text));
    if (found.length > 0) {
      hits.push({
        file: posix(relative(REPO_ROOT, file)),
        terms: found.map(({ term }) => reverse(term)),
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
    console.error(`no-private-data: ${file} contains ${terms.join(', ')} (shown reversed)`);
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

  console.log(
    `no-private-data: ${files.length} files clean, no *.private.* file in the working tree`,
  );
}

main();
