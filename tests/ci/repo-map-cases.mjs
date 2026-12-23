// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { compile, globMatcher, readMap } from '../../scripts/repo-map.mjs';

const cli = new URL('../../scripts/repo-map.mjs', import.meta.url).pathname;

const baseMap = {
  schema: 'repo-map/1',
  shared: ['package.json', '**/package.json', '*.md', 'docs/**'],
  sections: [
    { id: 'engine', title: 'Engine', does: 'Records and commands.', paths: ['packages/core/**'] },
    {
      id: 'tasks',
      title: 'Tasks',
      does: 'The task board.',
      paths: ['packages/core/src/tasks/**', 'tests/**/*task*'],
    },
    { id: 'checks', title: 'Checks', does: 'The gate.', paths: ['scripts/ci*', 'tests/**/*task*'] },
  ],
};

function repo(t, map = baseMap) {
  const root = mkdtempSync(join(tmpdir(), 'cf-repo-map-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'fixture@example.invalid');
  g('config', 'user.name', 'Fixture');
  g('config', 'commit.gpgsign', 'false');
  const put = (path, text = 'x\n') => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put('docs/map/sections.json', JSON.stringify(map));
  put('package.json', '{}\n');
  put('packages/core/src/a.ts');
  put('legacy/orphan.txt');
  g('add', '-A');
  g('commit', '-q', '-m', 'base');
  return { root, g, put };
}

const run = (root, ...args) =>
  spawnSync(process.execPath, [cli, ...args, '--root', root], { encoding: 'utf8' });

test('which names the most specific section, shared, and unowned', (t) => {
  const { root } = repo(t);
  const r = run(
    root,
    'which',
    'packages/core/src/a.ts',
    'packages/core/src/tasks/board.ts',
    'packages/ui/package.json',
    'legacy/orphan.txt',
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [
    'packages/core/src/a.ts\tengine',
    'packages/core/src/tasks/board.ts\ttasks',
    'packages/ui/package.json\tshared',
    'legacy/orphan.txt\tunowned',
  ]);
});

test('on a tie the earlier section wins, as in the Work Map', (t) => {
  const { root } = repo(t);
  const r = run(root, 'which', 'tests/unit/task-list.test.ts');
  assert.equal(r.stdout.trim(), 'tests/unit/task-list.test.ts\ttasks');
});

test('check passes when only old files are unowned, and counts them', (t) => {
  const { root, g, put } = repo(t);
  g('checkout', '-q', '-b', 'work');
  put('packages/core/src/b.ts');
  g('add', '-A');
  g('commit', '-q', '-m', 'owned');
  const r = run(root, 'check', '--base', 'main');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 owned by no section/u);
});

test('check fails on an added unowned file and names it with the fix', (t) => {
  const { root, g, put } = repo(t);
  g('checkout', '-q', '-b', 'work');
  put('newarea/thing.ts');
  put('packages/core/src/c.ts');
  g('add', '-A');
  g('commit', '-q', '-m', 'new area');
  const r = run(root, 'check', '--base', 'main');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /1 added file\(s\) belong to no section/u);
  assert.match(r.stderr, /^ {2}newarea\/thing\.ts$/mu);
  assert.doesNotMatch(r.stderr, /c\.ts/u);
  assert.match(r.stderr, /docs\/map\/sections\.json/u);
});

test('a file renamed into an unowned path counts as added', (t) => {
  const { root, g } = repo(t);
  g('checkout', '-q', '-b', 'work');
  mkdirSync(join(root, 'stray'));
  g('mv', 'packages/core/src/a.ts', 'stray/a.ts');
  g('commit', '-q', '-m', 'move');
  const r = run(root, 'check', '--base', 'main');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /stray\/a\.ts/u);
});

test('an invalid map stops with every problem named', (t) => {
  const bad = {
    schema: 'repo-map/1',
    repositories: ['product'],
    shared: [],
    sections: [
      { id: 'engine', title: 'Engine', does: '', paths: ['a/**'] },
      { id: 'engine', title: 'Again', does: 'x', paths: [''] },
    ],
  };
  const { root } = repo(t, bad);
  const r = run(root, 'which', 'a/b');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /section engine: does is empty/u);
  assert.match(r.stderr, /section engine: id appears twice/u);
  assert.match(r.stderr, /not a glob: ""/u);
  assert.match(r.stderr, /repositories, when given, must be a list of owner\/name/u);
});

test('a missing map and a missing --base are errors, not a pass', (t) => {
  const { root } = repo(t);
  assert.equal(run(root, 'check').status, 2);
  const r = spawnSync(process.execPath, [cli, 'which', 'x', '--root', root, '--map', 'nope.json'], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot read the map/u);
});

/** The matcher the tool had before: the glob rewritten as a regular expression. */
function asRegExp(glob) {
  const source = glob.replaceAll(/\*\*\/|\*\*|[^]/gu, (part) => {
    if (part === '**/') return '(?:.*/)?';
    if (part === '**') return '.*';
    if (part === '*') return '[^/]*';
    if (part === '?') return '[^/]';
    return part.replaceAll(/[.+^${}()|[\]\\]/gu, '\\$&');
  });
  return new RegExp(`^${source}$`, 'u');
}

const differences = (globs, paths) =>
  globs.flatMap((glob) => {
    const [matches, re] = [globMatcher(glob), asRegExp(glob)];
    return paths.filter((p) => matches(p) !== re.test(p)).map((p) => `${glob} on ${p}`);
  });

test('every glob in the map matches the same tracked files as its regular expression', () => {
  const root = new URL('../..', import.meta.url).pathname;
  const map = readMap(join(root, 'docs/map/sections.json'));
  const globs = [...map.shared, ...(map.tests ?? []), ...map.sections.flatMap((s) => s.paths)];
  const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const paths = tracked.split('\0').filter(Boolean);
  assert.ok(globs.length > 0 && paths.length > 0);
  assert.deepEqual(differences(globs, paths), []);
});

test('wildcards and special characters match as their regular expression does', () => {
  const globs = (
    '** **/a a/** a/**/b **/a/** a** **a a**/b *** **/**/b **/* * *.ts a/* a/*/b *a*b* ? a?b ?? a/? ' +
    '*? **? ?**/b a.b .a *.b [ab] a[b]* a(b)|c* a+b* ^a$* {a,b}* a\\b* -* a//b a//* /a /** a/ a/*/ ' +
    'a/**/ // **//b é* 😀? ?😀'
  ).split(' ');
  const pieces = ['a', 'b', '/', '.', '[', ']', '😀', '\n'];
  let paths = [''];
  const all = (
    'a/x/y/b x/a/y a.ts a/b.ts axxb [ab] a[b]c a(b)|c a+bc ^a$ {a,b}c a\\bc -a éa a\r a\u2028b ' +
    'a\u2029 x/\n/b'
  ).split(' ');
  all.push(...paths);
  for (let length = 1; length <= 4; length++) {
    paths = paths.flatMap((p) => pieces.map((piece) => p + piece));
    all.push(...paths);
  }
  assert.deepEqual(differences(globs, all), []);
  assert.equal(globMatcher('a/**/b')('a/b'), true);
  assert.equal(globMatcher('a/*/b')('a/x/y/b'), false);
  assert.equal(globMatcher('a.b')('axb'), false);
});

test('a hostile glob takes bounded time', () => {
  const path = `${'ab/'.repeat(400)}c`;
  const started = performance.now();
  for (const glob of [`${'**/'.repeat(200)}b`, `${'*a'.repeat(200)}b`, `${'**a'.repeat(200)}b`])
    assert.equal(compile({ shared: [glob], sections: [] })(path), null);
  assert.ok(performance.now() - started < 5000);
});
