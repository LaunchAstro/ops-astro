// SPDX-License-Identifier: AGPL-3.0-only
// A database test says its own suite facts (#4124), in one line among the
// comment lines it opens with:
//
//   // @database-suite invariant isolation: what it proves
//
// The kind is invariant or conformance, `isolation` stands there when
// `isolation tests` runs the suite too, and the words say what it proves. So two
// pull requests that each add a suite share no file, and a renamed test takes
// its facts along. A line that cannot be read whole is refused with its test's
// name: a suite read in part is a suite no required check runs.
//
// The form before it is still read, for a change begun with it: a file beside
// the lists, tests/db/suites/api/a.test.ts.json, holding { "kind", "isolation",
// "why" } for tests/api/a.test.ts. A test in both forms is refused.
// scripts/named-suites.ts is the one reader of either.
//
// keptSuites runs `named-suites.ts kept <base>`: a line taken out drops a suite
// with no list diff, so it fails on a suite the base commit named or marked
// isolation that the head does not, unless its test file was deleted or
// the pinned provider runner covers it through its shared explicit inventory.
// It reads the base from git in any layout it has had; what it cannot, fails.

import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SINGLE = 'tests/db/named-suites.json';
export const FOLDER = 'tests/db/named-suites';
export const ISOLATION = 'tests/db/isolation-suites.json';
export const SUITES = 'tests/db/suites';
/** The per-area lists' history, kept as it was when each suite got its own file. */
export const SUITES_HISTORY = 'tests/db/suites-history.json';
const KEYS = ['kind', 'isolation', 'why'] as const;
/** What a test's own line starts with, as `git grep` finds it in a base. */
export const TAG = '// @database-suite';
const LINE = /^\/\/ @database-suite (invariant|conformance)( isolation)?: \S/u;

export interface SuiteFile {
  suite: string;
  kind: 'invariant' | 'conformance';
  isolation: boolean;
}

export function refuse(file: string, why: string): never {
  throw new Error(`${file} ${why}`);
}

export const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Every file below `root`'s SUITES, as paths relative to it, sorted; a symlink is refused. */
function filesBelow(root: string, prefix = ''): string[] {
  return readdirSync(join(root, SUITES, prefix), { withFileTypes: true })
    .toSorted((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) refuse(`${SUITES}/${rel}`, 'is a symlink, not a suite file');
      return entry.isDirectory() ? filesBelow(root, rel) : [rel];
    });
}

/** One suite file, refused unless it names a test file and holds a known kind, isolation and why. */
function readSuiteFile(root: string, rel: string): SuiteFile {
  const file = `${SUITES}/${rel}`;
  if (!/(?:^|\/)[^/]+\.test\.tsx?\.json$/u.test(rel))
    refuse(file, 'is not <a test file below tests/>.json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(root, file), 'utf8'));
  } catch (error) {
    refuse(file, `is not valid JSON: ${message(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    refuse(file, 'must hold a JSON object');
  }
  const body = parsed as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!(KEYS as readonly string[]).includes(key)) {
      refuse(file, `has an unknown key "${key}"; it may hold ${KEYS.join(', ')}`);
    }
  }
  const { kind, isolation, why } = body;
  if (kind !== 'invariant' && kind !== 'conformance') {
    refuse(file, '"kind" must be "invariant" or "conformance"');
  }
  if (typeof isolation !== 'boolean') refuse(file, '"isolation" must be true or false');
  if (typeof why !== 'string' || why.trim() === '') refuse(file, '"why" must say what it proves');
  return { suite: `tests/${rel.slice(0, -'.json'.length)}`, kind, isolation };
}

/** What the test `suite` says of itself in the comment lines it opens with, or null: refused if unclear. */
export function suiteLine(suite: string, text: string): SuiteFile | null {
  const lines = text.split('\n');
  const end = lines.findIndex((line) => line !== '' && !line.startsWith('//'));
  const said = lines.slice(0, end === -1 ? undefined : end).filter((line) => line.startsWith(TAG));
  if (said.length === 0) return null;
  if (said.length > 1) refuse(suite, `has ${String(said.length)} "${TAG}" lines; it may have one`);
  const match = LINE.exec(said[0] ?? '');
  if (match === null) {
    refuse(suite, `must say "${TAG} <invariant|conformance>[ isolation]: <what it proves>"`);
  }
  return {
    suite,
    kind: match[1] as SuiteFile['kind'],
    isolation: match[2] !== undefined,
  };
}

/** Every test under `root` that says it is a database suite, sorted by its path. */
export const readSuiteLines = (root: string): SuiteFile[] =>
  globSync('tests/**/*.test.{ts,tsx}', { cwd: root })
    .toSorted()
    .map((path) => suiteLine(path, readFileSync(join(root, path), 'utf8')))
    .filter((said) => said !== null);

/** Whether each suite under `root` says its own facts, in either form, rather than a shared list. */
export const eachSaysItsOwn = (root: string): boolean =>
  existsSync(join(root, SUITES)) || readSuiteLines(root).length > 0;

/** Every suite under `root`, from its line or its file; the lists named in `old` may not sit beside them. */
export function readSuiteFiles(root: string, old: readonly string[]): SuiteFile[] {
  for (const path of old) {
    if (existsSync(join(root, path)))
      refuse(path, `is still here beside the suites' own facts; remove it`);
  }
  const files = existsSync(join(root, SUITES))
    ? filesBelow(root).map((rel) => readSuiteFile(root, rel))
    : [];
  const filed = new Set(files.map((entry) => entry.suite));
  const lines = readSuiteLines(root);
  for (const { suite } of lines) {
    if (filed.has(suite))
      refuse(suite, `says its suite facts itself and in ${SUITES}/; keep the line`);
  }
  return [...files, ...lines];
}

/** Whether two lists hold the same entries, in any order. */
const sameMembers = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.toSorted().every((entry, i) => entry === b.toSorted()[i]);

/**
 * Writes one file per suite in `manifest`, marking those in `isolation`, and
 * the history to SUITES_HISTORY, then reads the files back and throws unless
 * they hold the same suites, kinds and isolation set.
 */
export function writeSuiteFiles(
  root: string,
  manifest: Record<'comment' | 'invariant' | 'conformance', readonly string[]>,
  isolation: readonly string[],
  why: string,
): void {
  const isolated = new Set(isolation);
  for (const kind of ['invariant', 'conformance'] as const) {
    for (const suite of manifest[kind]) {
      if (!suite.startsWith('tests/')) refuse(suite, 'is not below tests/');
      const path = join(root, SUITES, `${suite.slice('tests/'.length)}.json`);
      mkdirSync(dirname(path), { recursive: true });
      const body = { kind, isolation: isolated.has(suite), why };
      writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
    }
  }
  const history = { comment: manifest.comment };
  writeFileSync(join(root, SUITES_HISTORY), `${JSON.stringify(history, null, 2)}\n`);
  const back = readSuiteFiles(root, []);
  const of = (kind: SuiteFile['kind']) => back.filter((e) => e.kind === kind).map((e) => e.suite);
  const marked = back.filter((e) => e.isolation).map((e) => e.suite);
  if (
    !sameMembers(of('invariant'), manifest.invariant) ||
    !sameMembers(of('conformance'), manifest.conformance) ||
    !sameMembers(marked, [...isolated])
  ) {
    throw new Error(`${SUITES}/ does not read back as the lists it was written from`);
  }
}

/** The suites on the base that the head no longer names, leaving out those whose test file was deleted. */
export function droppedSuites(
  base: readonly string[],
  head: readonly string[],
  deleted: readonly string[],
): string[] {
  const named = new Set(head);
  const gone = new Set(deleted);
  return base.filter((suite) => !named.has(suite) && !gone.has(suite));
}
