// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { scanPublicFiles } from '../../scripts/public-content-check.mjs';

const path = 'packages/ui/assets/licences/THIRD-PARTY-tiptap-pm.txt';
const upstream = readFileSync(
  new URL('../../packages/ui/node_modules/@tiptap/pm/THIRD_PARTY_LICENSES.md', import.meta.url),
);
const scan = (file, bytes = upstream) => scanPublicFiles([{ path: file, bytes }]);

test('the exact vendored notice retains its upstream attribution', () => {
  assert.deepEqual(scan(path), []);
});

test('the same contributor address is refused outside the exact vendored notice path', () => {
  for (const file of [
    'README.md',
    'apps/web/src/notice.ts',
    'packages/ui/assets/licences/other.txt',
    `${path}.copy`,
    `copy/${path}`,
    path.toLowerCase(),
  ]) {
    assert.deepEqual(scan(file), [{ file, rule: 'contributor-address' }]);
  }
});

test('changed notice bytes cannot inherit the contributor address allowance', () => {
  for (const bytes of [Buffer.concat([upstream, Buffer.from('\n')]), upstream.subarray(1)]) {
    assert.deepEqual(scan(path, bytes), [{ file: path, rule: 'contributor-address' }]);
  }
});

test('the vendored notice path retains every other content refusal', () => {
  const cases = [
    [['project', 'funding'].join(' '), 'project-finance-context'],
    [['https://', 'private.pitch', '.example'].join(''), 'private-pitch-url'],
    [['sponsorship', 'proposal'].join(' '), 'commercial-proposal'],
    [['', 'Users', 'private', 'document'].join('/'), 'personal-path'],
    [['synthetic', 'public', 'client'].join(''), 'excluded-token'],
    ['\0', 'non-text-foundation-file'],
  ];
  for (const [suffix, rule] of cases) {
    const bytes = Buffer.concat([upstream, Buffer.from(`\n${suffix}`)]);
    assert.ok(
      scan(path, bytes).some((finding) => finding.rule === rule),
      rule,
    );
  }
});
