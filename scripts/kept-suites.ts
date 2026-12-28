// SPDX-License-Identifier: AGPL-3.0-only
// Preserve named, isolation and explicit provider coverage across a committed change.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PROVIDER_SUITES, PROVIDER_RUNNER, readProviderSuites } from './provider-suites.ts';
import {
  SINGLE,
  FOLDER,
  ISOLATION,
  SUITES,
  SUITES_HISTORY,
  TAG,
  droppedSuites,
  message,
} from './suite-files.ts';

/** Everything the manifest has been held in, in any layout. */
const MANIFEST = [
  SINGLE,
  FOLDER,
  ISOLATION,
  SUITES,
  SUITES_HISTORY,
  PROVIDER_SUITES,
  PROVIDER_RUNNER,
];
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** Git's output in `cwd`; a failure names the command and its exit, not what git printed. */
function gitIn(cwd: string, args: readonly string[], input?: string): Buffer {
  const run = spawnSync('git', args, { cwd, input, maxBuffer: 1024 * 1024 * 1024 });
  if (run.error !== undefined || run.status !== 0) {
    throw new Error(`git ${args[0] ?? ''} failed (exit ${String(run.status)})`);
  }
  return run.stdout;
}

const hasCommit = (cwd: string, sha: string): boolean =>
  spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd }).status === 0;

/** The base, refused unless it is a full commit id other than all zeros. */
function baseOf(value: string | undefined, event: string): string {
  if (value === undefined || !COMMIT_ID.test(value)) {
    throw new Error(
      `the base ${JSON.stringify(value ?? '')} is not a 40 or 64 hex commit id, so no suite can be checked`,
    );
  }
  if (/^0+$/u.test(value)) {
    throw new Error(
      event === 'push'
        ? 'no base commit: the push to main has an all-zero `before`, which GitHub sends when a push creates the branch; this runs on pushes to main only, so the push is not one it can check'
        : `no base commit: the ${event} event's base is all zeros, so there is nothing to compare the head with`,
    );
  }
  return value;
}

/** Fetches the base when the checkout lacks it, as a shallow checkout may. */
function fetchBase(root: string, base: string): void {
  if (hasCommit(root, base)) return;
  const shallow = gitIn(root, ['rev-parse', '--is-shallow-repository']).toString().trim();
  const fetch = ['fetch', '--no-tags', '--quiet', ...(shallow === 'true' ? ['--depth=1'] : [])];
  try {
    gitIn(root, [...fetch, 'origin', base]);
  } catch (error) {
    throw new Error(`could not fetch the base commit ${base} from origin: ${message(error)}`, {
      cause: error,
    });
  }
  if (!hasCommit(root, base)) throw new Error(`the base ${base} is not a commit`);
}

/** The base's tests with a suite line anywhere in them; the reader decides which of them say it. */
function testsThatSay(root: string, base: string): string[] {
  const args = ['grep', '-l', '-z', '--full-name', '-e', `^${TAG}`, base, '--', ':/tests'];
  const run = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
  });
  // 1 is git grep's word for nothing found: a base from before the lines.
  if (run.status !== 0 && run.status !== 1)
    throw new Error(`git grep failed (${String(run.status)})`);
  return run.stdout
    .split('\0')
    .filter(Boolean)
    .map((found) => found.slice(base.length + 1));
}

/**
 * `changed`, led by a path under SUITES for each test whose suite line differs from the base's, so a
 * suite added, dropped or marked anew widens a scoped run as its list file did. A test that only
 * quotes such a line widens it too: that is the safe side.
 */
export function withSuiteFacts(changed: readonly string[], root: string, base: string): string[] {
  const args = [
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    `-G^${TAG}`,
    `${base}...HEAD`,
    '--',
    ':/tests',
  ];
  const moved = gitIn(root, args).toString().split('\0').filter(Boolean);
  return [...moved.map((path) => `${SUITES}: ${path} says other suite facts`), ...changed];
}

/** Writes the base's manifest files under `into` from git: the base is never checked out. */
function materialise(root: string, base: string, into: string): void {
  const paths = [...MANIFEST, ...testsThatSay(root, base)];
  const listing = gitIn(root, ['ls-tree', '-r', '-z', '--full-tree', base, '--', ...paths])
    .toString()
    .split('\0')
    .filter(Boolean);
  if (listing.length === 0) {
    throw new Error(`it holds none of ${MANIFEST.join(', ')}, and no test with a "${TAG}" line`);
  }
  const entries = listing.map((line) => {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/su.exec(line);
    if (match === null) throw new Error(`git ls-tree printed an entry that is not a file`);
    return { oid: match[1] ?? '', path: match[2] ?? '' };
  });
  // One git process for every blob: the per-suite layout is hundreds of files.
  const out = gitIn(root, ['cat-file', '--batch'], entries.map((e) => `${e.oid}\n`).join(''));
  let at = 0;
  for (const { oid, path } of entries) {
    const end = out.indexOf(0x0a, at);
    const header = /^([0-9a-f]+) blob (\d+)$/u.exec(out.subarray(at, end).toString());
    if (header?.[1] !== oid) throw new Error(`git cat-file could not read ${path}`);
    const size = Number(header[2]);
    mkdirSync(dirname(join(into, path)), { recursive: true });
    writeFileSync(join(into, path), out.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
}

/** The one reader's two lists: named-suites.ts passes its own, so nothing here reads by hand. */
export interface Readers {
  readNamedSuites: (root: string) => { invariant: string[]; conformance: string[] };
  readIsolationSuites: (root: string) => { invariant: string[] };
}

function suitesIn(root: string, read: Readers) {
  const { invariant, conformance } = read.readNamedSuites(root);
  return {
    invariant: new Set(invariant),
    named: [...new Set([...invariant, ...conformance])],
    isolation: [...new Set(read.readIsolationSuites(root).invariant)],
    provider: existsSync(join(root, PROVIDER_SUITES)) ? readProviderSuites(root) : [],
  };
}

/** The test files deleted between `base` and HEAD, and those renamed, old path to new. */
function changesSince(root: string, base: string) {
  const diff = ['diff', '--name-status', '-M', '-l0', '--diff-filter=DR', '-z', base, 'HEAD'];
  const fields = gitIn(root, diff).toString().split('\0').filter(Boolean);
  const deleted: string[] = [];
  const renamed = new Map<string, string>();
  for (let at = 0; at < fields.length; at += fields[at] === 'D' ? 2 : 3) {
    const [status = '', path = '', to = ''] = fields.slice(at, at + 3);
    if (status === 'D') deleted.push(path);
    else if (/^R\d+$/u.test(status) && to !== '') renamed.set(path, to);
    else throw new Error('git diff printed an entry that is not a deletion or a rename');
  }
  return { deleted, renamed };
}

/** Reads the base without checking it out, and always removes its temporary files. */
function suitesAtBase(root: string, base: string, read: Readers): ReturnType<typeof suitesIn> {
  const into = mkdtempSync(join(tmpdir(), 'named-suites-base-'));
  try {
    materialise(root, base, into);
    return suitesIn(into, read);
  } catch (error) {
    const why = message(error).replaceAll(`${into}/`, '');
    throw new Error(`at the base ${base}, ${why}`, { cause: error });
  } finally {
    rmSync(into, { recursive: true, force: true });
  }
}

/**
 * Throws naming each suite the base named, or marked isolation, that the checkout does not at its
 * path, or with its kind at its renamed test file's, unless that was deleted or provider-covered.
 * Provider coverage is retained too, so un-naming a suite never lets its later removal go unchecked.
 */
export function keptSuites(value: string | undefined, event = 'local', read: Readers): string {
  const base = baseOf(value, event);
  const root = gitIn(process.cwd(), ['rev-parse', '--show-toplevel']).toString().trim();
  fetchBase(root, base);
  const before = suitesAtBase(root, base, read);
  const after = suitesIn(root, read);
  const { deleted, renamed } = changesSince(root, base);
  const moved = (suites: string[]) => suites.map((suite) => renamed.get(suite) ?? suite);
  const named = droppedSuites(moved(before.named), [...after.named, ...after.provider], deleted);
  const isolation = droppedSuites(
    moved(before.isolation),
    [...after.isolation, ...after.provider],
    deleted,
  );
  const provider = droppedSuites(
    moved(before.provider),
    [...after.named, ...after.provider],
    deleted,
  );
  const kind = [...renamed]
    .filter(([from, to]) => before.named.includes(from) && after.named.includes(to))
    .filter(([from, to]) => before.invariant.has(from) !== after.invariant.has(to))
    .map(([, to]) => to);
  const from = new Map([...renamed].map(([old, to]) => [to, old]));
  const shown = (suite: string) => (from.has(suite) ? `${from.get(suite)} -> ${suite}` : suite);
  if (named.length + isolation.length + provider.length + kind.length > 0) {
    throw new Error(
      [
        `the head drops suites the base ${base} kept, and their test files are still here:`,
        ...named.map((suite) => `  no longer named: ${shown(suite)}`),
        ...isolation.map((suite) => `  no longer marked isolation: ${shown(suite)}`),
        ...provider.map((suite) => `  no longer covered by provider runner: ${shown(suite)}`),
        ...kind.map((suite) => `  named as another kind: ${shown(suite)}`),
        `Give each its "${TAG}" line again, retain it in ${PROVIDER_SUITES}, or delete its test file in the same change.`,
      ].join('\n'),
    );
  }
  const counts = (of: 'named' | 'isolation' | 'provider') =>
    `${of} ${before[of].length} -> ${after[of].length}`;
  return `every suite the base kept is kept: ${counts('named')}, ${counts('isolation')}, ${counts('provider')}.`;
}
