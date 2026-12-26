// SPDX-License-Identifier: AGPL-3.0-only
// The cruise refuses every new import problem and lets the known ones pass by
// name, from tests/ci/deps-cruise-known.txt, which may only shrink (#3723).
//
// Each case is a throwaway repository holding a copy of the real runner, so
// the list is read, compared with the base branch and refused as it is here.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const repoRoot = resolve(import.meta.dirname, '../..');
const LIST = 'tests/ci/deps-cruise-known.txt';
const RUNNER = 'scripts/deps-cruise.mjs';
const HOLDS = /the structural rules hold/u;

const CONFIG = `module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    { name: 'no-apps-to-tests', severity: 'error', from: { path: '^apps/' }, to: { path: '^tests/' } },
    { name: 'no-orphan-checks', severity: 'error', from: { path: '^scripts/', orphan: true }, to: {} },
  ],
  options: { parser: 'swc', doNotFollow: { path: 'node_modules' } },
};
`;
const importing = (...paths) => paths.map((path) => `import '${path}';\n`).join('');
const TREE = {
  '.dependency-cruiser.cjs': CONFIG,
  'tests/one.ts': 'export const one = 1;\n',
  'tests/two.ts': 'export const two = 2;\n',
  'apps/a.ts': importing('../tests/one.ts'),
  'apps/b.ts': importing('../tests/one.ts'),
  'packages/x.ts': importing('./y.ts'),
  'packages/y.ts': importing('./x.ts'),
  'packages/z.ts': 'export const z = 1;\n',
};
const A = 'no-apps-to-tests: apps/a.ts → tests/one.ts';
const B = 'no-apps-to-tests: apps/b.ts → tests/one.ts';
const RING = 'no-circular: packages/x.ts → packages/y.ts → packages/x.ts';
const KNOWN = [A, B, RING];
const listOf = (lines) => lines.map((line) => `${line}\n`).join('');

// A hook's GIT_DIR, or a base named for the real run, must not reach a fixture.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:GIT_|GITHUB_|BASE_SHA$|DEPS_CRUISE_)/u.test(name),
  ),
);

function put(root, files) {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (contents === null) rmSync(join(root, path));
    else writeFileSync(join(root, path), contents);
  }
}

function git(root, ...args) {
  const run = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
}

function commit(root) {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'case');
}

/** Runs the cruise on `change` over a main that holds `main` over TREE and the list. */
function cruise({ main = {}, change = {}, base = true, tool }) {
  const root = mkdtempSync(join(tmpdir(), 'hub-deps-known-'));
  try {
    put(root, { ...TREE, '.gitignore': 'node_modules\n', [LIST]: listOf(KNOWN) });
    mkdirSync(join(root, 'scripts'));
    copyFileSync(join(repoRoot, RUNNER), join(root, RUNNER));
    put(root, main);
    if (tool === undefined) {
      symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'));
    } else {
      put(root, { 'node_modules/.bin/depcruise': tool });
      chmodSync(join(root, 'node_modules/.bin/depcruise'), 0o755);
    }
    git(root, 'init', '-q');
    for (const [key, value] of [
      ['user.name', 'case'],
      ['user.email', 'case@example.invalid'],
      ['commit.gpgsign', 'false'],
      ['core.hooksPath', '/dev/null'],
    ]) {
      git(root, 'config', key, value);
    }
    commit(root);
    if (base) git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    // The change under test always runs this repository's runner.
    copyFileSync(join(repoRoot, RUNNER), join(root, RUNNER));
    put(root, change);
    return spawnSync(process.execPath, [RUNNER], { cwd: root, env, encoding: 'utf8' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function refused(run, ...because) {
  assert.notEqual(run.status, 0, `it passed: ${run.stdout}`);
  assert.doesNotMatch(run.stdout, HOLDS);
  for (const words of because) {
    assert.ok(run.stderr.includes(words), `not said: ${words}\n${run.stderr}`);
  }
}

function passes(run) {
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, HOLDS);
}

test('the known problems pass by name, and the run says how many', () => {
  const run = cruise({});
  passes(run);
  assert.match(run.stdout, /3 known problem\(s\)/u);
});

test('one problem more than the list is refused by name', () => {
  const run = cruise({ change: { 'apps/c.ts': importing('../tests/one.ts') } });
  refused(run, 'new problem: no-apps-to-tests: apps/c.ts → tests/one.ts');
  assert.ok(!run.stderr.includes(A), 'a known problem was reported as if it were new');
});

test('a known problem swapped for another is refused, the count unchanged', () => {
  refused(
    cruise({ change: { 'apps/b.ts': importing('../tests/two.ts') } }),
    'new problem: no-apps-to-tests: apps/b.ts → tests/two.ts',
    `no longer there: ${B}`,
  );
});

test('a swap with its line swapped in the list is refused', () => {
  const swapped = 'no-apps-to-tests: apps/b.ts → tests/two.ts';
  refused(
    cruise({
      change: { 'apps/b.ts': importing('../tests/two.ts'), [LIST]: listOf([A, swapped, RING]) },
    }),
    `not on the base's list: ${swapped}`,
  );
});

test('a new problem without an arrow is refused', () => {
  refused(
    cruise({ change: { 'scripts/alone.mjs': 'export const alone = 1;\n' } }),
    'new problem: no-orphan-checks: scripts/alone.mjs',
  );
});

test('a cycle grown by a member is a new problem, not the known one', () => {
  refused(
    cruise({
      change: { 'packages/y.ts': importing('./z.ts'), 'packages/z.ts': importing('./x.ts') },
    }),
    'new problem: no-circular: packages/x.ts → packages/y.ts → packages/z.ts → packages/x.ts',
    `no longer there: ${RING}`,
  );
});

test('a line added to the list is refused, though its problem is real', () => {
  const added = 'no-apps-to-tests: apps/c.ts → tests/one.ts';
  refused(
    cruise({
      change: { 'apps/c.ts': importing('../tests/one.ts'), [LIST]: listOf([...KNOWN, added]) },
    }),
    `not on the base's list: ${added}`,
  );
});

test('a line whose problem is gone is refused until it is taken out', () => {
  const fixed = { 'apps/b.ts': 'export const b = 1;\n' };
  refused(cruise({ change: fixed }), `no longer there: ${B}`);
  passes(cruise({ change: { ...fixed, [LIST]: listOf([A, RING]) } }));
});

test('a line written twice is refused', () => {
  refused(cruise({ change: { [LIST]: listOf([...KNOWN, A]) } }), `twice in the list: ${A}`);
});

const CLEAN = {
  'apps/a.ts': 'export const a = 1;\n',
  'apps/b.ts': 'export const b = 1;\n',
  'packages/y.ts': 'export const y = 1;\n',
};
for (const [name, list, words] of [
  ['an empty', '', 'is empty'],
  ['a missing', null, 'is missing'],
]) {
  test(`${name} list is refused, whether or not the tree has a problem`, () => {
    refused(cruise({ change: { [LIST]: list } }), words, `new problem: ${A}`);
    refused(cruise({ change: { ...CLEAN, [LIST]: list } }), words);
  });
}

test('the change that brings the list may, and once main has read one no list can return', () => {
  const [before, bring] = [{ [LIST]: null }, { [LIST]: listOf(KNOWN) }];
  passes(cruise({ main: { ...before, [RUNNER]: "import 'node:fs';\n" }, change: bring }));
  refused(cruise({ main: before, change: bring }), `not on the base's list: ${A}`);
});

test('a base that cannot be read is refused', () => {
  refused(cruise({ base: false }), 'cannot read the base');
});

test('a source the tool cannot parse is refused, the list untouched', () => {
  refused(
    cruise({ change: { 'apps/c.ts': 'this is ( not ] valid {{{\n' } }),
    'could not be parsed',
  );
});

for (const [name, tool, words] of [
  ['dies without a report', '#!/bin/sh\nexit 1\n', 'read no report'],
  ['ends 0 on an empty report', "#!/bin/sh\necho '{}'\n", 'names no violations'],
]) {
  test(`a tool that ${name} is refused`, () => {
    refused(cruise({ tool }), words);
  });
}
