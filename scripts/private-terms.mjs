/**
 * Loader for the organisation-specific vocabulary the private-data guards
 * match against.
 *
 * The vocabulary is deliberately **not** in this repository. It used to be,
 * stored character-reversed in two separate files, which is obfuscation rather
 * than protection: anyone reading those files recovered the whole list in one
 * step, and a public repository would have published it. Keeping the list out
 * of the tree entirely is the only version of this that actually holds.
 *
 * Sources, first one that yields terms wins:
 *
 *   1. `PRIVATE_TERMS`      - the list itself, newline separated. For CI, where
 *                             it comes from a repository secret.
 *   2. `PRIVATE_TERMS_FILE` - path to a list file.
 *   3. `config/private-terms.txt` - the default local path. Git-ignored.
 *
 * Format: one term per line. Blank lines and `#` comments are ignored. Terms
 * are matched case-insensitively and on word boundaries by the callers.
 *
 * See `config/private-terms.example.txt` for the shape of the file.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_TERMS_PATH = join(REPO_ROOT, 'config', 'private-terms.txt');

/** One term per line; `#` starts a comment. */
function parse(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter((line) => line.length > 0);
}

function fromFile(path) {
  try {
    return { terms: parse(readFileSync(path, 'utf8')), source: path };
  } catch {
    return null;
  }
}

/**
 * Returns `{ terms, source }`, or `null` when no list is configured.
 *
 * Callers decide what a missing list means. It must never silently pass: a
 * guard that matches an empty list reports success over any input, which is
 * worse than no guard at all because it looks like it ran.
 */
export function loadPrivateTerms(env = process.env) {
  if (env.PRIVATE_TERMS && env.PRIVATE_TERMS.trim().length > 0) {
    const terms = parse(env.PRIVATE_TERMS);
    if (terms.length > 0) return { terms, source: 'PRIVATE_TERMS' };
  }
  if (env.PRIVATE_TERMS_FILE) {
    const found = fromFile(env.PRIVATE_TERMS_FILE);
    if (found && found.terms.length > 0) return found;
    return null; // named explicitly and unusable: do not quietly fall through
  }
  const found = fromFile(DEFAULT_TERMS_PATH);
  if (found && found.terms.length > 0) return found;
  return null;
}

/**
 * Match a term only when it is not glued to other letters or digits, so that a
 * short place name does not fire on an identifier that merely contains it as a
 * substring. Separators such as `-`, `.`, `_` and `@` still count as
 * boundaries, which is how the terms appear in real host names and mail
 * addresses.
 *
 * Deliberately no literal examples here. This file is scanned by the guard like
 * any other, so an example that happened to collide with a real term would make
 * the guard flag its own loader.
 */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function compileTermPatterns(terms) {
  return terms.map((term) => {
    const lower = term.toLowerCase();
    return {
      term,
      re: new RegExp(`(?<![a-z0-9])${escapeRe(lower)}(?![a-z0-9])`),
    };
  });
}

/**
 * A term is reported by position and length only. Printing the term would put
 * the vocabulary into CI logs, which are often more widely readable than the
 * repository itself - the same mistake in a different place.
 */
export function redact(term) {
  return `${term.length}-character term`;
}
