// SPDX-License-Identifier: AGPL-3.0-only
//
// d06-generated's 18 parts ran in every M5 pre-check batch (about 1000 s each,
// about 5 hours of machine time a batch) and again in the nightly job on main.
// Nathan, 22 Dec 2026 (Q85): it leaves the pre-check batch, stays in the
// nightly, and runs in a batch only when the batch changes one of its inputs.
// The batch is a merge group on the self-hosted M5 runner; the nightly calls
// db-conformance directly and never passes through this, and a hosted merge
// queue (github-hosted) still runs everything.

import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { batchLeavesOut } from '../../scripts/ci-scope-batch.ts';
import { readScopeMap } from '../../scripts/ci-scope.ts';

const root = resolve(import.meta.dirname, '../..');
const map = readScopeMap(join(root, 'scripts/ci-scope.json'));
const D06 = 'tests/acceptance/d06-generated.test.ts';
const rules = map.batchOnlyWhenTouched ?? {};

it('the scope map lists d06-generated with its inputs', () => {
  expect(Object.keys(rules)).toStrictEqual([D06]);
  // Its generator, the command surface it drives, the API, the schema, and the
  // conformance runner and plan that run it: never the web app or the docs.
  const covers = (path: string): boolean => (rules[D06] ?? []).some((p) => path.startsWith(p));
  for (const path of [
    'tests/acceptance/d06-generated.test.ts',
    'packages/core-commands/src/registry.ts',
    'apps/api/src/server.ts',
    'migrations/20261222000000_example.sql',
    'scripts/db-conformance.mjs',
    'tests/db/shard-plan.json',
    'pnpm-lock.yaml',
  ])
    expect(covers(path), path).toBe(true);
  for (const path of ['apps/web/src/app.tsx', 'docs/local/API.md', 'tests/web/a.test.tsx'])
    expect(covers(path), path).toBe(false);
});

it('a batch that changes none of its inputs leaves d06-generated out', () => {
  expect(
    batchLeavesOut('merge_group', 'self-hosted', ['apps/web/src/dock/task-dock.ts'], rules),
  ).toStrictEqual([D06]);
  expect(batchLeavesOut('merge_group', 'self-hosted', ['docs/local/API.md'], rules)).toStrictEqual([
    D06,
  ]);
});

it('a batch that changes one of its inputs runs it', () => {
  for (const path of [
    'tests/acceptance/d06-cases.ts',
    'packages/core-commands/src/registry.ts',
    'migrations/20261222000000_example.sql',
  ]) {
    expect(
      batchLeavesOut('merge_group', 'self-hosted', ['apps/web/x.ts', path], rules),
      path,
    ).toStrictEqual([]);
  }
});

it('anything but the self-hosted merge group runs it: the hosted queue, a pull request, a push', () => {
  const web = ['apps/web/src/dock/task-dock.ts'];
  expect(batchLeavesOut('merge_group', 'github-hosted', web, rules)).toStrictEqual([]);
  expect(batchLeavesOut('merge_group', '', web, rules)).toStrictEqual([]);
  expect(batchLeavesOut('pull_request', 'self-hosted', web, rules)).toStrictEqual([]);
  expect(batchLeavesOut('push', 'self-hosted', web, rules)).toStrictEqual([]);
});

it('a batch whose changed files could not be read runs it', () => {
  expect(batchLeavesOut('merge_group', 'self-hosted', undefined, rules)).toStrictEqual([]);
  expect(batchLeavesOut('merge_group', 'self-hosted', [], rules)).toStrictEqual([]);
});
