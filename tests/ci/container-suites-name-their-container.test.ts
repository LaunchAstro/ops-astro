// SPDX-License-Identifier: AGPL-3.0-only
//
// Every container suite (tests/ci/container-suites.json) that uses the
// fixture's Postgres container takes its name from one place,
// `tests/support/fixture-container.ts`, and refuses to start at its top when it
// will run against a database without one, so an unset name is never reported
// as the behaviour the suite tests (#2659). A suite that skips without it, or
// sets it itself to prove the fixture's own refusal, is named below with why.

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const listed: readonly string[] = (
  JSON.parse(readFileSync('tests/ci/container-suites.json', 'utf8')) as { suites: string[] }
).suites;

const EXEMPT: Readonly<Record<string, string>> = {
  'tests/ci/fixture-database-url-container-proof.test.ts':
    'skips without it: it proves the fixture refuses another server container',
  'tests/ci/fixture-clone-refuses-another-container.test.ts':
    'skips without it, and sets it to another container to prove the clone refuses one',
  'tests/fixture/snapshot/snapshot-clone-and-privileges.test.ts':
    "sets it to '--help' to prove the clone fallback refuses a name that is not a container",
};

const REFUSES_AT_TOP = /^refuseWithoutFixtureContainer\(\);$/mu;

/**
 * Whether a suite's code names FIXTURE_PG_CONTAINER itself, in any form
 * (`process.env['…']`, `process.env.…`, a destructuring, a string handed on):
 * the name, outside comments, anywhere in the source (Sol's S2662-1 on
 * 5bceeab: a destructured read passed a check that knew only the bracket).
 */
function namesTheVariable(source: string): boolean {
  const code = source.replaceAll(/\/\*[\s\S]*?\*\//gu, '').replaceAll(/\/\/.*$/gmu, '');
  return code.includes('FIXTURE_PG_CONTAINER');
}

const others = listed.filter((file) => !(file in EXEMPT));
const viaHelper = others.filter((file) =>
  readFileSync(file, 'utf8').includes("from '../support/fixture-container"),
);

describe('container suites name their container through one check', () => {
  it('names FIXTURE_PG_CONTAINER in no container suite but the named few', () => {
    expect(others.filter((file) => namesTheVariable(readFileSync(file, 'utf8')))).toEqual([]);
  });

  it.each([
    ['a bracket read', "const c = process.env['FIXTURE_PG_CONTAINER'] ?? '';"],
    ['a dotted read', 'const c = process.env.FIXTURE_PG_CONTAINER;'],
    ['a destructured read', 'const { FIXTURE_PG_CONTAINER: container } = process.env;'],
    ['a name handed on', "const c = environmentValue('FIXTURE_PG_CONTAINER');"],
  ])('catches %s', (_form, source) => {
    expect(namesTheVariable(source)).toBe(true);
  });

  it('passes a suite that takes it from the module, whatever its comments say', () => {
    expect(
      namesTheVariable(
        '// FIXTURE_PG_CONTAINER names it\n/* FIXTURE_PG_CONTAINER */\nconst c = fixtureContainer();',
      ),
    ).toBe(false);
  });

  it.each(viaHelper)('%s refuses to start at its top without one', (file) => {
    expect(readFileSync(file, 'utf8')).toMatch(REFUSES_AT_TOP);
  });

  it('covers the suites S0-5 broke on', () => {
    expect(viaHelper).toContain('tests/operations/s0-5-lock-order.test.ts');
  });

  it.each(Object.entries(EXEMPT))('keeps %s exempt only while it is listed (%s)', (file) => {
    expect(existsSync(file) && listed.includes(file)).toBe(true);
  });
});
