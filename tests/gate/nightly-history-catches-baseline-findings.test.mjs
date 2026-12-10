// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { firstPushFixture, source, tokenShaped } from './first-push-fixture.mjs';

const history = (f) => {
  const result = spawnSync(
    'bash',
    [join(source, 'scripts/ops/nightly-parts.sh'), '--history', f.repo, f.git('rev-parse', 'HEAD')],
    {
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, HUB_GATE_TERMS: f.terms },
    },
  );
  return { ...result, output: result.stdout + result.stderr };
};

test('the nightly history stage accepts a clean complete history', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  const result = history(f);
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
