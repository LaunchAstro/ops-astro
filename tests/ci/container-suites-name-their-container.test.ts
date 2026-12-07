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
import { dirname, join, relative, resolve } from 'node:path';
import { parseAst } from 'vite';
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

const REFUSE = 'refuseWithoutFixtureContainer';
const SHARED = 'tests/support/fixture-container.ts';

/** Whether `specifier`, imported by `suite`, is the shared module: a `.` path to it, never a package. */
const fromShared = (suite: string, specifier: string): boolean =>
  specifier.startsWith('.') && relative(ROOT, resolve(ROOT, dirname(suite), specifier)) === SHARED;

/**
 * Whether a suite runs the shared refusal when it loads: imported from the
 * shared module and called as a statement of the module itself, read from its
 * syntax tree, so a call in a comment, a string or a function is none (Sol's
 * S2665-1 on 164367d). The import is resolved from the suite's own folder, as
 * `importGraph` resolves it, so a module elsewhere ending the same way is not
 * the shared one (S2665-2 on a39972b), and only a `.` specifier is a path, as
 * there: a bare one is a package (S2666-1 on fb5efb1).
 */
function refusesAtTop(suite: string, source: string): boolean {
  const { body } = parseAst(source, { lang: 'ts' });
  const imported = body.some(
    (node) =>
      node.type === 'ImportDeclaration' &&
      fromShared(suite, String(node.source.value)) &&
      node.specifiers.some(
        (one) =>
          one.type === 'ImportSpecifier' &&
          one.local.name === REFUSE &&
          ('name' in one.imported ? one.imported.name : one.imported.value) === REFUSE,
      ),
  );
  return (
    imported &&
    body.some(
      (node) =>
        node.type === 'ExpressionStatement' &&
        node.expression.type === 'CallExpression' &&
        node.expression.callee.type === 'Identifier' &&
        node.expression.callee.name === REFUSE,
    )
  );
}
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
      if (refusesAtTop(suite, text(suite))) return [];
      return [`${suite} reaches ${module} but does not refuse at its top`];
    });
}

const SUITE_AT = 'tests/x/planted-refusal.test.ts';
const runsOf = (suite: string): string[] => [suite, ...importGraph(suite).files];
const checked = listed.filter((suite) => !(suite in EXEMPT));

describe('container suites name their container through one check', () => {
  it('names it in no listed suite, nor in any module one runs, but through a named reader', () => {
    expect(checked.flatMap((suite) => problems(suite, runsOf(suite), textOf))).toEqual([]);
  });

  it('holds S0-5 to it: it reaches the shared module and refuses at its top', () => {
    const suite = 'tests/operations/s0-5-lock-order.test.ts';
    expect(runsOf(suite)).toContain('tests/support/fixture-container.ts');
    expect(refusesAtTop(suite, textOf(suite))).toBe(true);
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
});

describe('the refusal is a statement the suite runs when it loads', () => {
  const IMPORT =
    'import { refuseWithoutFixtureContainer } from "../support/fixture-container.ts";\n';
  const CALL = 'refuseWithoutFixtureContainer();\n';

  it('passes the call imported from the shared module and made at the top', () => {
    expect(refusesAtTop(SUITE_AT, `${IMPORT}${CALL}fixtureContainer();`)).toBe(true);
  });

  it.each([
    ['in a block comment', `${IMPORT}/*\n${CALL}*/`],
    ['in a line comment', `${IMPORT}// ${CALL}`],
    ['in a template string', `${IMPORT}const t = \`\n${CALL}\`;`],
    ['in a function never called', `${IMPORT}function later() {\n${CALL}}`],
    [
      'imported from elsewhere',
      `import { refuseWithoutFixtureContainer } from "./other.ts";\n${CALL}`,
    ],
    ['called but never imported', CALL],
    [
      'imported from a look-alike module with the same path ending',
      `import { refuseWithoutFixtureContainer } from "./sol-planted/support/fixture-container.ts";\n${CALL}`,
    ],
    [
      'imported as a bare package from a suite beside the shared module',
      `import { refuseWithoutFixtureContainer } from "fixture-container.ts";\n${CALL}`,
      'tests/support/planted-refusal.test.ts',
    ],
    [
      'imported by a path that resolves outside tests/support',
      `import { refuseWithoutFixtureContainer } from "../../support/fixture-container.ts";\n${CALL}`,
    ],
  ])('refuses one %s', (_where, source, suite = SUITE_AT) => {
    expect(refusesAtTop(suite, source)).toBe(false);
  });

  it('refuses a suite reaching a named reader without it, and passes one with it', () => {
    const runs = [SUITE_AT, 'tests/support/fixture-container.ts'];
    const without = (file: string) => (file === SUITE_AT ? 'fixtureContainer();' : NAME);
    const withIt = (file: string) => (file === SUITE_AT ? `${IMPORT}${CALL}` : NAME);
    expect(problems(SUITE_AT, runs, without)).toHaveLength(1);
    expect(problems(SUITE_AT, runs, withIt)).toEqual([]);
  });
});
