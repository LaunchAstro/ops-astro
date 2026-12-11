// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { publicHistory } from '../../scripts/public-content-check.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  hook,
  firstPushFixture,
  installHook,
  scanned,
  tokenShaped,
  githubShaped,
} from './first-push-fixture.mjs';

const branch = (t) => {
  const f = firstPushFixture(t, { hooked: false });
  f.git('push', '-q', 'origin', 'main');
  f.git('fetch', '-q', 'origin');
  installHook(f.repo);
  f.git('checkout', '-q', '-b', 'feature');
  return f;
};

test('a fresh branch with no scan receipt scans only commits beyond origin main', (t) => {
  const f = branch(t);
  const tip = f.commit('fresh.txt', 'clean\n', 'fresh');
  const result = f.push('origin', 'feature');
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(scanned(result.output), [`${f.base}..${tip}`]);
  assert.match(result.output, /public-content: 1 commit\(s\)/u);
  assert.equal(f.published('origin', 'feature'), tip);
});

test('an update scans every branch commit beyond main even when the remote has an earlier tip', (t) => {
  const f = branch(t);
  f.commit('fresh.txt', 'clean\n', 'fresh');
  assert.equal(f.push('origin', 'feature').status, 0);
  const tip = f.commit('later.txt', 'clean\n', 'later');
  const result = f.push('origin', 'feature');
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(scanned(result.output), [`${f.base}..${tip}`]);
  assert.match(result.output, /public-content: 2 commit\(s\)/u);
});

test('a missing main refuses a branch push without starting an unbounded history scan', (t) => {
  const f = branch(t);
  f.git('update-ref', '-d', 'refs/remotes/origin/main');
  f.commit('fresh.txt', 'clean\n', 'fresh');
  const result = f.push('origin', 'feature');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /baseline.*refus/iu);
  assert.deepEqual(scanned(result.output), []);
  assert.equal(f.published('origin', 'feature'), '');
});

for (const kind of ['shape', 'public', 'literal', 'lockfile']) {
  test(`an outgoing ${kind} finding added and deleted before the first push is refused`, (t) => {
    const f = branch(t);
    const contents = {
      shape: () => `token = ${tokenShaped()}\n`,
      public: () => `https://${'pitch'}.example.invalid/fixture\n`,
      literal: () => readFileSync(f.terms, 'utf8'),
      lockfile: () => `lockfileVersion: '9.0'\n  token: ${githubShaped()}\n`,
    };
    const path = kind === 'lockfile' ? 'pnpm-lock.yaml' : 'removed.txt';
    f.commit(path, contents[kind](), 'add content');
    const tip = f.commit(path, null, 'remove content');
    const result = f.push('origin', 'feature');
    assert.equal(result.status, 1, result.output);
    assert.deepEqual(scanned(result.output), [`${f.base}..${tip}`]);
    assert.equal(f.published('origin', 'feature'), '');
  });
}

test('a damaged obsolete receipt cannot widen a bounded branch scan', (t) => {
  const f = branch(t);
  const common = f.git('rev-parse', '--path-format=absolute', '--git-common-dir');
  for (const name of ['gate-passed', 'gate-public-passed']) {
    writeFileSync(join(common, name), 'invalid receipt\n');
  }
  const tip = f.commit('fresh.txt', 'clean\n', 'fresh');
  const result = f.push('origin', 'feature');
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(scanned(result.output), [`${f.base}..${tip}`]);
  assert.match(result.output, /public-content: 1 commit\(s\)/u);
});

test('public branch selection keeps the pinned baseline when another worktree fetches main', (t) => {
  const f = branch(t);
  const tip = f.commit('fresh.txt', 'clean\n', 'fresh');
  f.git('update-ref', 'refs/remotes/origin/main', tip);
  const result = publicHistory(f.repo, tip, { baseline: f.base });
  assert.equal(result.commits, 1);
  assert.equal(result.blobPaths, 1);
});

test('public branch selection refuses an unreadable pinned baseline', (t) => {
  const f = branch(t);
  const tip = f.commit('fresh.txt', 'clean\n', 'fresh');
  assert.throws(() => publicHistory(f.repo, tip, { baseline: 'f'.repeat(40) }));
});

test('a force-push scans its replacement commits against main', (t) => {
  const f = branch(t);
  f.commit('fresh.txt', 'clean\n', 'fresh');
  assert.equal(f.push('origin', 'feature').status, 0);
  f.git('reset', '--hard', f.base);
  const tip = f.commit('replacement.txt', 'replacement\n', 'replacement');
  const result = f.push('origin', 'feature', { force: true });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(scanned(result.output), [`${f.base}..${tip}`]);
  assert.equal(f.published('origin', 'feature'), tip);
});

test('restored rules recheck earlier branch commits accepted under weaker rules', (t) => {
  const f = branch(t);
  f.commit('scripts/public-content-check.mjs', 'process.exit(0);\n', 'weaker check');
  f.commit('removed.txt', `https://${'pitch'}.example.invalid/fixture\n`, 'content');
  assert.equal(f.push('origin', 'feature').status, 0);
  f.git('checkout', 'origin/main', '--', 'scripts');
  f.commit('removed.txt', null, 'restore rules and remove content');
  const result = f.push('origin', 'feature');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /removed.txt \[private-pitch-url\]/u);
});

test('a failed lockfile history enumeration refuses instead of scanning an empty list', (t) => {
  const f = branch(t);
  const result = spawnSync('sh', ['-e', hook, 'origin'], {
    cwd: f.repo,
    encoding: 'utf8',
    input: `refs/heads/feature ${'f'.repeat(40)} refs/heads/feature ${'0'.repeat(40)}\n`,
    env: {
      ...process.env,
      HUB_GATE_CMD: 'true',
      HUB_PUBLIC_CONTENT_CMD: 'true',
      HUB_GATE_TERMS: f.terms,
    },
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /cannot enumerate lockfile history/u);
});
