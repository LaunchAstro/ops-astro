// SPDX-License-Identifier: AGPL-3.0-only
//
// ORCH91 MAGNETS step 1: deleting a suite's own file drops it with no list diff, so `database
// conformance gate` runs `node scripts/named-suites.ts kept <base>`. It reads the base's manifest in
// any layout it has had and fails on each suite the base named or marked isolation that the head
// does not: a deleted test file takes its suite with it, a renamed one takes it to the new path.
// The script cases run the real script in a throwaway git repository; the wiring case, in
// named-suites-kept-wiring.test.ts, reads ci.yml.

import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withSuiteFacts } from '../../scripts/kept-suites.ts';
import {
  A,
  B,
  C,
  dir,
  GIT_ENV,
  git,
  head,
  kept,
  repoWith,
  fileOf,
  suite,
  PER_SUITE,
  PER_AREA,
  SINGLE,
  TO_PER_SUITE,
  TESTS,
  LINES,
  says,
  type Files,
} from './named-suites-kept-fixture.ts';

describe('a suite named at the base stays named at the head', () => {
  it('passes a head that names every suite the base named, printing the counts', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(C)]: suite('conformance', false) });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('named 2 -> 3, isolation 1 -> 1');
  });

  it('fails naming every suite the head stopped naming while its test file stays', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(A)]: null, [fileOf(B)]: null });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(A);
    expect(run.out).toContain(B);
  });

  it('fails when a suite marked isolation at the base is unmarked at the same path', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(A)]: suite('invariant', false) });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toMatch(/isolation/u);
    expect(run.out).toContain(A);
    expect(run.out).not.toContain(B);
  });

  it('passes a suite whose test file was deleted with it', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(B)]: null, [B]: null });
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('named 2 -> 1, isolation 1 -> 1');
  });
});

/** Renames A's test file to `to` in the head, removing A's suite file and writing `named`. */
function renamed(to: string, named: Files) {
  const { repo, base } = repoWith(PER_SUITE);
  git(repo, 'mv', A, to);
  head(repo, { [fileOf(A)]: null, ...named });
  return kept(repo, base);
}

describe('a renamed test file keeps its suite at the new path', () => {
  const MOVED = 'tests/api/moved.test.ts';

  it('passes a rename that takes the suite, its kind and its isolation to the new path', () => {
    const run = renamed(MOVED, { [fileOf(MOVED)]: suite('invariant', true) });
    expect(run.status, run.out).toBe(0);
  });

  it.each([
    ['is not named', MOVED, {}],
    ['differs only in case and is not named', 'tests/api/A.test.ts', {}],
    ['is not marked isolation', MOVED, { [fileOf(MOVED)]: suite('invariant', false) }],
    ['is named as another kind', MOVED, { [fileOf(MOVED)]: suite('conformance', true) }],
  ])('fails when the new path %s, naming the old path and the new', (_, to, named: Files) => {
    const run = renamed(to, named);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(`${A} -> ${to}`);
  });
});

describe('a suite that says so in its own test', () => {
  const toLines: Files = { ...LINES, [fileOf(A)]: null, [fileOf(B)]: null };

  it('is kept when it moves from its list file into its test, and as it stays there', () => {
    const { repo, base } = repoWith(PER_SUITE);
    const lines = head(repo, toLines);
    expect(kept(repo, base).out).toContain('named 2 -> 2, isolation 1 -> 1');
    head(repo, { [C]: says('conformance', '// @vitest-environment node\n') });
    const run = kept(repo, lines);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('named 2 -> 3, isolation 1 -> 1');
  });

  it.each([
    ['loses its line in the move', PER_SUITE, { ...toLines, [A]: 'test a' }],
    ['loses its isolation in the move', PER_SUITE, { ...toLines, [A]: says('invariant') }],
    ['loses its line later', LINES, { [A]: "import 'x';\n" }],
    [
      'only quotes the line later',
      LINES,
      { [A]: `const t = \`\n${says('invariant isolation')}\`;\n` },
    ],
    ['loses its isolation later', LINES, { [A]: says('invariant') }],
  ])('fails by name when it %s', (_, from: Files, to: Files) => {
    const { repo, base } = repoWith(from);
    head(repo, to);
    const run = kept(repo, base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(A);
    expect(run.out).not.toContain(B);
  });
});

describe('a suite line, when its test is renamed or changed', () => {
  it('takes its facts along when its test is renamed, and fails if its kind changes on the way', () => {
    const to = 'tests/api/moved.test.ts';
    for (const [facts, status] of [
      ['invariant isolation', 0],
      ['conformance isolation', 1],
    ] as const) {
      const { repo, base } = repoWith({
        ...LINES,
        [A]: `${says('invariant isolation')}${'x\n'.repeat(40)}`,
      });
      git(repo, 'mv', A, to);
      head(repo, { [to]: `${says(facts)}${'x\n'.repeat(40)}` });
      const run = kept(repo, base);
      expect(run.status, run.out).toBe(status);
      if (status === 1) expect(run.out).toContain(`${A} -> ${to}`);
    }
  });

  it('widens a scoped run when its facts change, and not when the rest of it does', () => {
    const { repo, base } = repoWith(LINES);
    head(repo, { [A]: `${says('invariant isolation')}more\n` });
    expect(withSuiteFacts([A], repo, base)).toEqual([A]);
    head(repo, { [C]: says('conformance') });
    expect(withSuiteFacts([A, C], repo, base)).toEqual([
      `tests/db/suites: ${C} says other suite facts`,
      A,
      C,
    ]);
  });
});

describe('the base, in every layout it has had and wherever it is', () => {
  it.each([
    ['per-area', PER_AREA],
    ['single-file', SINGLE],
  ])('reads a base in the %s layout with its isolation list', (_, layout: Files) => {
    const same = repoWith(layout);
    head(same.repo, TO_PER_SUITE);
    const run = kept(same.repo, same.base);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('named 2 -> 2, isolation 1 -> 1');
    for (const [path, body] of Object.entries({ [B]: null, [A]: suite('invariant', false) })) {
      const dropped = repoWith(layout);
      head(dropped.repo, { ...TO_PER_SUITE, [fileOf(path)]: body });
      const lost = kept(dropped.repo, dropped.base);
      expect(lost.status, lost.out).toBe(1);
      expect(lost.out).toContain(path);
    }
  });

  it('fetches a base the depth-1 checkout does not hold', () => {
    const { repo, base } = repoWith(PER_SUITE);
    head(repo, { [fileOf(C)]: suite('conformance', false) });
    const remote = join(mkdtempSync(join(dir, 'remote-')), 'remote.git');
    git(dir, 'init', '-q', '--bare', remote);
    git(repo, 'push', '-q', remote, 'main');
    const shallow = join(mkdtempSync(join(dir, 'shallow-')), 'work');
    git(dir, 'clone', '-q', '--depth', '1', '--branch', 'main', `file://${remote}`, shallow);
    expect(
      spawnSync('git', ['cat-file', '-e', base], { cwd: shallow, env: GIT_ENV }).status,
    ).not.toBe(0);
    const run = kept(shallow, base);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('named 2 -> 3, isolation 1 -> 1');
  });
});

describe('the check fails closed', () => {
  it('refuses a base that is not a full commit id', () => {
    const { repo, base } = repoWith(PER_SUITE);
    for (const bad of [
      '',
      base.slice(0, 7),
      'HEAD',
      '--output=/dev/null',
      'g'.repeat(40),
      `${base}a`,
      `${base}\n`,
    ]) {
      const run = kept(repo, bad);
      expect(run.status, JSON.stringify(bad)).toBe(1);
      expect(run.out).toMatch(/40 or 64 hex/u);
    }
    expect(kept(repo).status).toBe(1);
  });

  it('refuses an all-zero base on every event, and says why on a push', () => {
    const { repo } = repoWith(PER_SUITE);
    for (const event of ['pull_request', 'merge_group', 'push']) {
      const run = kept(repo, '0'.repeat(40), event);
      expect(run.status, event).toBe(1);
      expect(run.out).toMatch(/no base commit/u);
    }
    expect(kept(repo, '0'.repeat(40), 'push').out).toMatch(/push to main/u);
  });

  it('fails when git can neither find nor fetch the base', () => {
    const { repo } = repoWith(PER_SUITE);
    const run = kept(repo, 'f'.repeat(40));
    expect(run.status, run.out).toBe(1);
    expect(run.out).toMatch(/could not fetch/u);
  });

  it('fails on a base whose manifest it cannot read, naming the file', () => {
    const broken = repoWith({ ...PER_SUITE, [fileOf(A)]: '{not json' });
    head(broken.repo, { [fileOf(A)]: suite('invariant', true) });
    const run = kept(broken.repo, broken.base);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain(fileOf(A));
    expect(run.out).toMatch(/at the base/u);
    const none = repoWith(TESTS);
    head(none.repo, PER_SUITE);
    const empty = kept(none.repo, none.base);
    expect(empty.status, empty.out).toBe(1);
    expect(empty.out).toMatch(/at the base/u);
  });
});
