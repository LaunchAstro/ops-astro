// SPDX-License-Identifier: AGPL-3.0-only
//
// A container suite (tests/ci/container-suites.json) takes the fixture's
// container name from `tests/support/fixture-container.ts` and refuses at its
// top without it, so an unset name is never reported as the behaviour the
// suite tests (#2659, #2663). Here no listed suite outside EXEMPT names
// FIXTURE_PG_CONTAINER, in its own text or in any module it runs
// (`importGraph`'s walk), except through a named reader below, and a suite
// reaching a reader refuses at its top. The test is a plain text search,
// comments and strings included, so there is no parsing to fool (Sol's
// S2662-1 and S2662-2 on #2662).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importGraph, ROOT } from '../support/import-graph.ts';

const NAME = 'FIXTURE_PG_CONTAINER';
const listed: readonly string[] = (
  JSON.parse(readFileSync('tests/ci/container-suites.json', 'utf8')) as { suites: string[] }
).suites;

/** Listed suites that use the variable on purpose, each with why. */
const EXEMPT: Readonly<Record<string, string>> = {
  'tests/ci/fixture-database-url-container-proof.test.ts':
    'skips without it: it proves the fixture refuses another server container',
  'tests/ci/fixture-clone-refuses-another-container.test.ts':
    'skips without it, and sets it to another container to prove the clone refuses one',
  'tests/fixture/snapshot/snapshot-clone-and-privileges.test.ts':
    "sets it to '--help' to prove the clone fallback refuses a name that is not a container",
  'tests/fixture/snapshot/snapshot-container-identity-proof.test.ts':
    "skips without FIXTURE_PROOF_OTHER_URL: it proves snapshot.ts's fallback refuses a container that is not the DATABASE_URL server",
};

/** Modules that may read the variable, each with why; a suite reaching one refuses at its top. */
const READERS: Readonly<Record<string, string>> = {
  'tests/support/fixture-container.ts': 'the one place a container suite takes the name from',
  'tests/fixture/snapshot/snapshot.ts':
    "the fixture's clone fallback, which proves the container runs the DATABASE_URL server before it creates anything",
};

const REFUSES_AT_TOP = /^refuseWithoutFixtureContainer\(\);$/mu;
const textOf = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

/** What is wrong with one suite, given the modules it runs (itself first) and their text. */
function problems(
  suite: string,
  runs: readonly string[],
  text: (file: string) => string,
): string[] {
  if (text(suite).includes(NAME)) return [`${suite} names ${NAME} itself`];
  return runs
    .filter((module) => module !== suite && text(module).includes(NAME))
    .flatMap((module) => {
      if (!(module in READERS)) return [`${suite} reaches ${module}, which names ${NAME}`];
      if (REFUSES_AT_TOP.test(text(suite))) return [];
      return [`${suite} reaches ${module} but does not refuse at its top`];
    });
}

const runsOf = (suite: string): string[] => [suite, ...importGraph(suite).files];
const checked = listed.filter((suite) => !(suite in EXEMPT));

describe('container suites name their container through one check', () => {
  it('names it in no listed suite, nor in any module one runs, but through a named reader', () => {
    expect(checked.flatMap((suite) => problems(suite, runsOf(suite), textOf))).toEqual([]);
  });

  it('holds S0-5 to it: it reaches the shared module and refuses at its top', () => {
    const suite = 'tests/operations/s0-5-lock-order.test.ts';
    expect(runsOf(suite)).toContain('tests/support/fixture-container.ts');
    expect(textOf(suite)).toMatch(REFUSES_AT_TOP);
  });

  it('follows imports: a suite that names nothing itself still reaches snapshot.ts', () => {
    const suite = 'tests/fixture/snapshot/snapshot-container-identity-proof.test.ts';
    expect(textOf(suite)).not.toContain(NAME);
    expect(runsOf(suite)).toContain('tests/fixture/snapshot/snapshot.ts');
  });

  it.each(Object.entries(EXEMPT))(
    'keeps %s exempt only while it is listed and uses it (%s)',
    (file) => {
      expect(listed).toContain(file);
      expect(runsOf(file).some((module) => textOf(module).includes(NAME))).toBe(true);
    },
  );

  it.each(Object.keys(READERS))('keeps %s a reader only while it exists and reads it', (file) => {
    expect(existsSync(join(ROOT, file)) && textOf(file).includes(NAME)).toBe(true);
  });
});

describe('the check, on planted suites', () => {
  const SUITE = 'tests/x/planted.test.ts';
  const HELPER = 'tests/x/helper.ts';
  const planted = (suite: string, helper: string) => (file: string) =>
    file === SUITE ? suite : helper;

  it.each([
    ['a bracket read', "const c = process.env['FIXTURE_PG_CONTAINER'] ?? '';"],
    ['a dotted read', 'const c = process.env.FIXTURE_PG_CONTAINER;'],
    ['a destructured read', 'const { FIXTURE_PG_CONTAINER: c } = process.env;'],
    ['a name handed on', "const c = environmentValue('FIXTURE_PG_CONTAINER');"],
    [
      'a URL, then a read',
      "const u = 'http://x'; const { FIXTURE_PG_CONTAINER: c } = process.env;",
    ],
    ['a comment', '// FIXTURE_PG_CONTAINER names it\nconst c = fixtureContainer();'],
  ])('refuses a suite that names it: %s', (_form, source) => {
    expect(problems(SUITE, [SUITE], planted(source, ''))).toHaveLength(1);
  });

  it('refuses a suite that names nothing itself but imports a helper that reads it', () => {
    const helper = "export const c = process.env['FIXTURE_PG_CONTAINER'];";
    expect(problems(SUITE, [SUITE, HELPER], planted('h();', helper))).toEqual([
      `${SUITE} reaches ${HELPER}, which names ${NAME}`,
    ]);
  });

  it('refuses a suite reaching a named reader without refusing at its top', () => {
    const runs = [SUITE, 'tests/support/fixture-container.ts'];
    const text = (file: string) => (file === SUITE ? 'fixtureContainer();' : NAME);
    expect(problems(SUITE, runs, text)).toHaveLength(1);
    const refusing = (file: string) =>
      file === SUITE ? 'refuseWithoutFixtureContainer();\nfixtureContainer();' : NAME;
    expect(problems(SUITE, runs, refusing)).toEqual([]);
  });
});
