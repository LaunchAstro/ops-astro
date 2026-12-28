// SPDX-License-Identifier: AGPL-3.0-only
// Runs the real retention command against disposable committed repositories.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts/named-suites.ts');
export const dir: string = mkdtempSync(join(tmpdir(), 'named-suites-kept-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Git without the machine's own settings (signing, hooks, URL rewrites).
export const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env['PATH'],
  HOME: dir,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
export const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** Files by path: a string is written as is, anything else as JSON; null removes the file. */
export type Files = Record<string, unknown>;

function write(repo: string, files: Files): void {
  for (const [path, body] of Object.entries(files)) {
    const file = join(repo, path);
    rmSync(file, { recursive: true, force: true });
    if (body === null) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  }
}

const commit = (repo: string, message: string): string => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
};

/** A new repository whose first commit, the base, holds `files`. */
export function repoWith(files: Files): { repo: string; base: string } {
  const repo = mkdtempSync(join(dir, 'repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, files);
  return { repo, base: commit(repo, 'base') };
}

/** Commits `files` over the base as the head. */
export const head = (repo: string, files: Files): string => {
  write(repo, files);
  return commit(repo, 'head');
};

/** Runs the check as the gate does, in `repo`, on `event`. */
export function kept(
  repo: string,
  base?: string,
  event = 'pull_request',
): { status: number | null; out: string } {
  const args = base === undefined ? [SCRIPT, 'kept'] : [SCRIPT, 'kept', base];
  const run = spawnSync(process.execPath, args, {
    cwd: repo,
    env: { ...GIT_ENV, GITHUB_EVENT_NAME: event },
    encoding: 'utf8',
  });
  return { status: run.status, out: run.stdout + run.stderr };
}

export const A = 'tests/api/a.test.ts';
export const B = 'tests/api/b.test.ts';
export const C = 'tests/api/c.test.ts';
export const suite = (
  kind: string,
  isolation: boolean,
): { kind: string; isolation: boolean; why: string } => ({ kind, isolation, why: 'w' });
export const fileOf = (path: string): string =>
  `tests/db/suites/${path.slice('tests/'.length)}.json`;
export const TESTS: Files = { [A]: 'test a', [B]: 'test b', [C]: 'test c' };

/** A test that says its own facts, as every suite does now. */
export const says = (facts: string, first = '// SPDX-License-Identifier: X\n'): string =>
  `${first}// @database-suite ${facts}: w\n\nimport 'x';\n`;
/** The same two suites as PER_SUITE, each saying so in its own test. */
export const LINES: Files = {
  ...TESTS,
  [A]: says('invariant isolation'),
  [B]: says('conformance'),
};

/** A named invariant and isolation, B named conformance, each in a file of its own. */
export const PER_SUITE: Files = {
  ...TESTS,
  [fileOf(A)]: suite('invariant', true),
  [fileOf(B)]: suite('conformance', false),
};
/** The same suites in the per-area folder and the isolation list. */
export const PER_AREA: Files = {
  ...TESTS,
  'tests/db/named-suites/_history.json': { comment: ['why the suites are named'] },
  'tests/db/named-suites/tests-api.json': { invariant: [A], conformance: [B] },
  'tests/db/isolation-suites.json': { invariant: [A] },
};
/** The same suites in the single file and the isolation list. */
export const SINGLE: Files = {
  ...TESTS,
  'tests/db/named-suites.json': { comment: [], invariant: [A], conformance: [B] },
  'tests/db/isolation-suites.json': { invariant: [A] },
};
/** The head's switch from an older layout to one file per suite. */
export const TO_PER_SUITE: Files = {
  'tests/db/named-suites': null,
  'tests/db/named-suites.json': null,
  'tests/db/isolation-suites.json': null,
  [fileOf(A)]: suite('invariant', true),
  [fileOf(B)]: suite('conformance', false),
};
