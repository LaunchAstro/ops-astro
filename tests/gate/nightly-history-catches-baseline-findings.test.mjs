// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { firstPushFixture, source, tokenShaped, githubShaped } from './first-push-fixture.mjs';

const history = (f, repo = f.repo) => {
  const installed = join(f.scratch, 'installed runner');
  mkdirSync(installed);
  copyFileSync(join(source, 'scripts/ops/nightly-parts.sh'), join(installed, 'nightly-parts.sh'));
  mkdirSync(join(f.repo, '.husky'));
  copyFileSync(join(source, '.husky/pre-push'), join(f.repo, '.husky/pre-push'));
  const result = spawnSync(
    'bash',
    [join(installed, 'nightly-parts.sh'), '--history', repo, f.git('rev-parse', 'HEAD')],
    {
      cwd: f.scratch,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, HUB_GATE_TERMS: f.terms },
    },
  );
  return { ...result, output: result.stdout + result.stderr };
};

test('a copied nightly runner accepts a clean complete history from the supplied repository', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  const result = history(f);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /history scan passed/u);
});

test('a copied nightly runner resolves a relative repository path from the calling directory', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  const result = history(f, 'local');
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /history scan passed/u);
});

test('the nightly history stage refuses a credential deleted before the main baseline', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  f.commit('old.txt', `token = ${tokenShaped()}\n`, 'old content');
  f.commit('old.txt', null, 'remove old content');
  f.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const result = history(f);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /contamination/u);
});

for (const kind of ['public', 'literal', 'lockfile']) {
  test(`the nightly stage refuses deleted historical ${kind} content despite a main baseline and receipts`, (t) => {
    const f = firstPushFixture(t, { hooked: false });
    const path = kind === 'lockfile' ? 'pnpm-lock.yaml' : 'removed.txt';
    const content =
      kind === 'public'
        ? `https://${'pitch'}.example.invalid/fixture\n`
        : kind === 'literal'
          ? readFileSync(f.terms, 'utf8')
          : `lockfileVersion: '9.0'\n  token: ${githubShaped()}\n`;
    f.commit(path, content, 'content');
    f.commit(path, null, 'remove content');
    f.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const common = f.git('rev-parse', '--path-format=absolute', '--git-common-dir');
    writeFileSync(join(common, 'gate-passed'), 'damaged receipt\n');
    writeFileSync(join(common, 'gate-public-passed'), 'damaged receipt\n');
    const result = history(f);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /refusing the push/iu);
  });
}

test('the nightly Gitleaks history scan refuses a deleted key outside the lockfile', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  const marker = githubShaped();
  f.commit('old.txt', `token = ${marker}\n`, 'old content');
  f.commit('old.txt', null, 'remove old content');
  const result = history(f);
  assert.equal(result.output.includes(marker), false, 'the generated key must stay redacted');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/u);
});

// #3750: the nightly runs the two halves as steps of their own.
const step = (f, name) => {
  const result = spawnSync(
    'sh',
    [join(source, 'scripts/gate/full-history.sh'), f.repo, f.git('rev-parse', 'HEAD'), name],
    {
      cwd: f.scratch,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, HUB_GATE_TERMS: f.terms },
    },
  );
  return { ...result, output: result.stdout + result.stderr };
};

test('each history step finds its own kind of finding, and only the two together say the scan passed', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  assert.equal(step(f, 'content').status, 0);
  const secrets = step(f, 'secrets');
  assert.equal(secrets.status, 0, secrets.output);
  assert.doesNotMatch(secrets.output, /history scan passed/u);
  f.commit('old.txt', `token = ${githubShaped()}\n`, 'old content');
  f.commit('old.txt', null, 'remove old content');
  const leak = step(f, 'secrets');
  assert.equal(leak.status, 1, leak.output);
  assert.match(leak.output, /leaks found/u);
  f.commit('named.txt', readFileSync(f.terms, 'utf8'), 'content');
  f.commit('named.txt', null, 'remove content');
  const content = step(f, 'content');
  assert.equal(content.status, 1, content.output);
  assert.match(content.output, /refusing the push/iu);
});

test('an unknown history step is refused, never passed', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  const result = step(f, 'secret');
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /no history scan step 'secret'/u);
});

test('the nightly history stage refuses when its private list cannot be read', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  rmSync(f.terms);
  const result = history(f);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /literal sweep did not run/u);
});
