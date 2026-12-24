// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const cli = new URL('../../scripts/repo-map.mjs', import.meta.url).pathname;
const OUT = 'docs/map/connections.md';

const map = {
  schema: 'repo-map/1',
  shared: ['package.json', '**/package.json', 'docs/**'],
  sections: [
    { id: 'engine', title: 'Engine', does: 'Records.', paths: ['packages/core/**'] },
    { id: 'tasks', title: 'Tasks', does: 'Board.', paths: ['packages/core/src/tasks/**'] },
    { id: 'web', title: 'Web', does: 'The app.', paths: ['apps/web/**'] },
    { id: 'wire', title: 'Wire', does: 'Contract.', paths: ['packages/wire/**'] },
  ],
};

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), 'cf-repo-map-conn-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  g('init', '-q', '-b', 'main');
  put('docs/map/sections.json', JSON.stringify(map));
  put('package.json', '{"name":"root","private":true}');
  put('packages/core/package.json', '{"name":"@x/core","dependencies":{"@x/wire":"workspace:*"}}');
  put('packages/wire/package.json', '{"name":"@x/wire"}');
  put(
    'apps/web/package.json',
    '{"name":"@x/web","dependencies":{"@x/wire":"workspace:*","react":"19"},"devDependencies":{"@x/core":"workspace:*"}}',
  );
  put('packages/wire/src/index.ts', 'export const surface = 1;\n');
  put('packages/core/src/index.ts', "export * from './tasks/board.js';\n");
  put(
    'packages/core/src/tasks/board.ts',
    "import { surface } from '@x/wire';\nexport { surface };\n",
  );
  put('apps/web/main.tsx', "import React from 'react';\nimport { surface } from '@x/wire';\n");
  g('add', '-A');
  return { root, g, put };
}

const run = (root, ...args) =>
  spawnSync(process.execPath, [cli, ...args, '--root', root], { encoding: 'utf8' });

test('connections --write lists package and section edges from the code', (t) => {
  const { root } = repo(t);
  const r = run(root, 'connections', '--write');
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(join(root, OUT), 'utf8');
  assert.match(text, /^- `packages\/core` \(@x\/core\) → `packages\/wire`$/mu);
  assert.match(text, /^- `apps\/web` \(@x\/web\) → `packages\/core`, `packages\/wire`$/mu);
  assert.match(text, /^- `packages\/wire` \(@x\/wire\) → nothing$/mu);
  assert.doesNotMatch(text, /react/u);
  // A relative import (engine's index re-exports tasks) and a package import
  // (tasks and web read wire) each make a section edge.
  assert.match(text, /^- engine → tasks$/mu);
  assert.match(text, /^- tasks → wire$/mu);
  assert.match(text, /^- web → wire$/mu);
  assert.match(text, /^- wire → nothing$/mu);
});

test('two runs on one tree write identical bytes', (t) => {
  const { root } = repo(t);
  run(root, 'connections', '--write');
  const first = readFileSync(join(root, OUT), 'utf8');
  run(root, 'connections', '--write');
  assert.equal(readFileSync(join(root, OUT), 'utf8'), first);
});

test('connections --check passes when fresh and names the edge when stale', (t) => {
  const { root, g, put } = repo(t);
  run(root, 'connections', '--write');
  assert.equal(run(root, 'connections', '--check').status, 0);
  put('packages/wire/src/extra.ts', "import { x } from '../../../apps/web/main.tsx';\n");
  g('add', '-A');
  const r = run(root, 'connections', '--check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\+ - wire → web/u);
  assert.match(r.stderr, /connections --write/u);
});

test('a missing connections file fails the check', (t) => {
  const { root } = repo(t);
  const r = run(root, 'connections', '--check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing/u);
});

test('a type-only import and a dynamic import both count', (t) => {
  const { root, g, put } = repo(t);
  put(
    'apps/web/lazy.ts',
    "// import { no } from '../../packages/core/src/index.ts';\nconst m = await import('../../packages/core/src/index.ts');\nimport type { T } from '../../packages/core/src/tasks/board.ts';\n",
  );
  g('add', '-A');
  run(root, 'connections', '--write');
  const text = readFileSync(join(root, OUT), 'utf8');
  assert.match(text, /^- web → engine, tasks, wire$/mu);
});

test('workspace folders come from pnpm-workspace.yaml, and an import alone makes a package edge', (t) => {
  const { root, g, put } = repo(t);
  put('pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n  - 'apps/*'\nother: 1\n");
  put('apps/api/app.ts', "import { surface } from '../../packages/wire/src/index.ts';\n");
  g('add', '-A');
  run(root, 'connections', '--write');
  const text = readFileSync(join(root, OUT), 'utf8');
  assert.match(text, /^- `apps\/api` → `packages\/wire`$/mu);
});

test('test files make no edge', (t) => {
  const { root, g, put } = repo(t);
  put('packages/wire/src/wire.test.ts', "import '../../../apps/web/main.tsx';\n");
  put('tests/wire/x.ts', "import '../../apps/web/main.tsx';\n");
  g('add', '-A');
  run(root, 'connections', '--write');
  const text = readFileSync(join(root, OUT), 'utf8');
  assert.match(text, /^- wire → nothing$/mu);
  assert.match(text, /^- `packages\/wire` \(@x\/wire\) → nothing$/mu);
});
