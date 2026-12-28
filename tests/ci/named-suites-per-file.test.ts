// SPDX-License-Identifier: AGPL-3.0-only
// The per-area lists under tests/db/named-suites/ and tests/db/isolation-suites.json
// were still files most pull requests edited: 12 of the 23 merges to main from
// 3 October touched them (MERGE-PLAN item 5, ORCH91 MAGNETS step 1). So each
// named suite gets a file of its own under tests/db/suites/, at the suite's
// path below tests/, and the readers read the folder. Two pull requests that
// add suites then add two files and never touch the same one. This proves
// the conversion of the real lists loses nothing, the reader refuses a file it
// cannot trust and names it, and a suite dropped from the manifest is caught
// unless its test file went with it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { readIsolationSuites, readNamedSuites, suitesToFiles } from '../../scripts/named-suites.ts';
import { droppedSuites } from '../../scripts/suite-files.ts';

const ROOT = join(import.meta.dirname, '../..');
const AREAS = 'tests/db/named-suites';
const ISOLATION = 'tests/db/isolation-suites.json';
const SUITES = 'tests/db/suites';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'suite-files-'));
  made.push(root);
  mkdirSync(join(root, 'tests/db'), { recursive: true });
  return root;
}

/** A root whose per-suite folder holds these files: a string is written as is, anything else as JSON. */
function suites(files: Record<string, unknown>): string {
  const root = tempRoot();
  for (const [name, body] of Object.entries(files)) {
    const path = join(root, SUITES, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
  }
  return root;
}

function refused(files: Record<string, unknown>, file: string, reason: RegExp): void {
  const read = () => readNamedSuites(suites(files));
  expect(read).toThrow(reason);
  expect(read).toThrow(`${SUITES}/${file}`);
}

const sorted = (list: readonly string[]) => list.toSorted();

/**
 * Main when the suites got their own files (81e60ec): the last commit with the lists. The
 * converter is proven on its lists here; that the committed files lost nothing against main is
 * the database gate's `kept` step on every change (named-suites-kept.test.ts), so this case
 * does not compare the live tree, which grows with every new suite.
 */
const LISTS_PARENT = '81e60ec5c8bf22abaad5c10fa93220388711ebd1';
const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

/** A root holding the lists exactly as the parent commit had them. */
function listsRoot(): string {
  const root = tempRoot();
  const paths = git('ls-tree', '-r', '--name-only', LISTS_PARENT, '--', AREAS, ISOLATION);
  for (const path of paths.split('\n').filter(Boolean)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), git('show', `${LISTS_PARENT}:${path}`));
  }
  return root;
}

it('converts the lists the parent commit had into one file per suite, losing nothing', () => {
  const lists = listsRoot();
  const before = readNamedSuites(lists);
  const isolationBefore = readIsolationSuites(lists);
  const root = listsRoot();
  suitesToFiles(root);
  expect(existsSync(join(root, AREAS))).toBe(false);
  expect(existsSync(join(root, ISOLATION))).toBe(false);
  const after = readNamedSuites(root);
  expect(sorted(after.invariant)).toStrictEqual(sorted(before.invariant));
  expect(sorted(after.conformance)).toStrictEqual(sorted(before.conformance));
  expect(new Set([...after.invariant, ...after.conformance]).size).toBe(
    before.invariant.length + before.conformance.length,
  );
  expect(sorted(readIsolationSuites(root).invariant)).toStrictEqual(
    sorted(isolationBefore.invariant),
  );
  expect(after.comment).toStrictEqual(before.comment);
});

it("reads a suite's path from where its file sits, and its kind and isolation from the file", () => {
  const root = suites({
    'api/a.test.ts.json': { kind: 'invariant', isolation: true, why: 'the crossing' },
    'runtime/deep/b.test.tsx.json': { kind: 'conformance', isolation: true, why: 'a contract' },
  });
  expect(readNamedSuites(root)).toStrictEqual({
    comment: [],
    invariant: ['tests/api/a.test.ts'],
    conformance: ['tests/runtime/deep/b.test.tsx'],
  });
  expect(readIsolationSuites(root)).toStrictEqual({
    invariant: ['tests/api/a.test.ts', 'tests/runtime/deep/b.test.tsx'],
  });
});

it('refuses a suite file it cannot trust, and names it', () => {
  const ok = { kind: 'invariant', isolation: false, why: 'w' };
  refused({ 'api/a.test.ts.json': { ...ok, extra: 1 } }, 'api/a.test.ts.json', /unknown key/u);
  refused({ 'api/a.test.ts.json': { ...ok, kind: 'other' } }, 'api/a.test.ts.json', /kind/u);
  refused(
    { 'api/a.test.ts.json': { ...ok, isolation: 'yes' } },
    'api/a.test.ts.json',
    /isolation/u,
  );
  refused({ 'api/a.test.ts.json': { ...ok, why: '' } }, 'api/a.test.ts.json', /why/u);
  refused({ 'api/a.test.ts.json': '{not json' }, 'api/a.test.ts.json', /not valid JSON/u);
  refused({ 'api/a.test.ts': ok }, 'api/a.test.ts', /\.json/u);
  refused({ '.json': ok }, '.json', /test file/u);
  refused({ 'api.json': ok }, 'api.json', /test file/u);
  refused({ 'api/a.ts.json': ok }, 'api/a.ts.json', /test file/u);
  refused({ '.test.ts.json': ok }, '.test.ts.json', /test file/u);
  refused({ 'api/.test.tsx.json': ok }, 'api/.test.tsx.json', /test file/u);
});

/** A root whose tests hold these texts. */
function tests(files: Record<string, string>): string {
  const root = tempRoot();
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

it('reads what each test says of itself in the comment lines it opens with, and nowhere else', () => {
  const root = tests({
    'tests/api/a.test.ts':
      '// SPDX\n// @database-suite invariant isolation: the crossing\n// More.\n',
    'tests/web/b.test.tsx':
      '// @vitest-environment jsdom\n\n// @database-suite conformance: a contract\nx',
    'tests/ci/quotes.test.ts': 'const text = `\n// @database-suite invariant: words\n`;\n',
    'tests/ci/late.test.ts': "import 'x';\n// @database-suite invariant: too late\n",
    'tests/api/helper.ts': '// @database-suite invariant: no test\n',
  });
  expect(readNamedSuites(root)).toStrictEqual({
    comment: [],
    invariant: ['tests/api/a.test.ts'],
    conformance: ['tests/web/b.test.tsx'],
  });
  expect(readIsolationSuites(root)).toStrictEqual({ invariant: ['tests/api/a.test.ts'] });
});

it.each([
  ['no kind', '// @database-suite: why\n', /must say/u],
  ['another kind', '// @database-suite other: why\n', /must say/u],
  ['another word for isolation', '// @database-suite invariant isolated: why\n', /must say/u],
  ['no reason', '// @database-suite invariant isolation:\n', /must say/u],
  ['a longer tag', '// @database-suites invariant: why\n', /must say/u],
  ['two lines', '// @database-suite invariant: a\n// @database-suite conformance: b\n', /has 2/u],
])('refuses a test whose line has %s, and names it', (_, text, reason) => {
  const read = () => readNamedSuites(tests({ 'tests/api/a.test.ts': text }));
  expect(read).toThrow(reason);
  expect(read).toThrow('tests/api/a.test.ts');
});

it('refuses a test in both forms, and an old list beside the lines', () => {
  const line = '// @database-suite invariant: w\n';
  const list = { kind: 'invariant', isolation: false, why: 'w' };
  const both = suites({ 'api/a.test.ts.json': list });
  mkdirSync(join(both, 'tests/api'), { recursive: true });
  writeFileSync(join(both, 'tests/api/b.test.ts'), line);
  expect(readNamedSuites(both).invariant).toStrictEqual([
    'tests/api/a.test.ts',
    'tests/api/b.test.ts',
  ]);
  writeFileSync(join(both, 'tests/api/a.test.ts'), line);
  expect(() => readNamedSuites(both)).toThrow(
    /tests\/api\/a\.test\.ts says its suite facts itself and in/u,
  );
  const old = tests({ 'tests/api/a.test.ts': line, [ISOLATION]: '{"invariant":[]}' });
  expect(() => readNamedSuites(old)).toThrow(ISOLATION);
});

it('refuses a tree where no suite is named at all, rather than reading none', () => {
  expect(() => readNamedSuites(tests({ 'tests/api/a.test.ts': "import 'x';\n" }))).toThrow();
});

it('refuses a symlink among the suite files by name, and never reads what it points at', () => {
  const root = suites({ 'api/a.test.ts.json': { kind: 'invariant', isolation: true, why: 'w' } });
  const elsewhere = join(root, 'elsewhere.json');
  writeFileSync(elsewhere, JSON.stringify({ kind: 'invariant', isolation: true, why: 'w' }));
  symlinkSync(elsewhere, join(root, SUITES, 'api/b.test.ts.json'));
  expect(() => readNamedSuites(root)).toThrow(/symlink/u);
  expect(() => readNamedSuites(root)).toThrow(`${SUITES}/api/b.test.ts.json`);
});

it('refuses a tree that holds the old lists beside the per-suite folder', () => {
  const root = suites({ 'api/a.test.ts.json': { kind: 'invariant', isolation: false, why: 'w' } });
  mkdirSync(join(root, AREAS));
  expect(() => readNamedSuites(root)).toThrow(AREAS);
  const other = suites({ 'api/a.test.ts.json': { kind: 'invariant', isolation: false, why: 'w' } });
  writeFileSync(join(other, ISOLATION), '{"invariant":[]}');
  expect(() => readIsolationSuites(other)).toThrow(ISOLATION);
  expect(() => readNamedSuites(other)).toThrow(ISOLATION);
});

it('names a suite the head dropped, unless its test file was deleted in the same change', () => {
  const base = ['tests/api/a.test.ts', 'tests/api/b.test.ts', 'tests/api/c.test.ts'];
  expect(droppedSuites(base, ['tests/api/a.test.ts'], ['tests/api/c.test.ts'])).toStrictEqual([
    'tests/api/b.test.ts',
  ]);
  expect(droppedSuites(base, [...base, 'tests/api/d.test.ts'], [])).toStrictEqual([]);
});
