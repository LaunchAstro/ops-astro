// SPDX-License-Identifier: AGPL-3.0-only
//
// `verdictLine`, the producer `db-conformance` prints each run item's verdict
// with, judges the item from its own report: `ok` only when the report names
// exactly the requested file and some of its tests ran. A failed assertion
// and a skip fail the protected component by that detail, each beside a
// passing control that differs from it only in the failure, so neither case
// can pass for a missing verdict instead.

import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  type ItemResult,
  PROTECTED,
  protectedVerdicts,
  verdictLine,
} from '../../scripts/local/journey-proofs.ts';

const root = resolve(import.meta.dirname, '../..');
const suites = PROTECTED.flatMap(([, files]) => files);
const SUITE = 'tests/records/records-integrity.test.ts';

/** A run of `suite` whose report names `file` and holds tests of these statuses. */
const result = (file: string, statuses: readonly string[]): ItemResult => ({
  run: { status: 0, signal: null },
  report: {
    success: true,
    errors: [],
    testResults: [
      {
        name: resolve(root, file),
        message: '',
        assertionResults: statuses.map((status) => ({ status })),
      },
    ],
  },
  moved: 12,
  clientSessions: 1,
  cost: 2,
});
const PASSED = ['passed', 'passed', 'passed'];

/** The domain model's verdict when SUITE's three tests have these statuses and every other suite passed. */
const domainModel = (statuses: readonly string[]) => {
  const lines = suites.map((suite) =>
    verdictLine(suite, result(suite, suite === SUITE ? statuses : PASSED)),
  );
  const expected = { invariant: suites, conformance: [], restartLeg: true };
  return protectedVerdicts(lines.join('\n'), expected).find(
    (verdict) => verdict.case === 'protected: domain model',
  );
};

it('a report of another file gives a failed verdict', () => {
  expect(verdictLine(SUITE, result(SUITE, PASSED))).toMatch(/^db-conformance: verdict ok /u);
  const other = verdictLine(SUITE, result('tests/records/slot-law.test.ts', PASSED));
  expect(other).toBe(
    `db-conformance: verdict failed ${SUITE}: the report is not of this file alone`,
  );
});

it('a suite with no executed assertions gives a failed verdict', () => {
  expect(verdictLine(SUITE, result(SUITE, []))).toBe(
    `db-conformance: verdict failed ${SUITE}: no executed assertions`,
  );
});

it('a failed assertion fails its component by that detail, beside a passing control', () => {
  expect(domainModel(PASSED)?.status).toBe('pass');
  const failed = domainModel(['passed', 'failed', 'passed']);
  expect(failed?.status).toBe('fail');
  expect(failed?.detail).toBe(`${SUITE}: failed assertion`);
  expect(failed?.detail).not.toContain('no verdict in this run');
});

it('a skipped test fails its component by that detail, beside a passing control', () => {
  expect(domainModel(PASSED)?.status).toBe('pass');
  const skipped = domainModel(['passed', 'skipped', 'passed']);
  expect(skipped?.status).toBe('fail');
  expect(skipped?.detail).toBe(`${SUITE}: skipped`);
  expect(skipped?.detail).not.toContain('no verdict in this run');
});

// 22 Dec 2026: staging-hosted-roles ended `verdict failed ...: skipped; no
// executed assertions` and nothing else; its describe block's `beforeAll` had
// failed under load. The verdict now names the first test that did not run and
// the hook error that stopped it, and still fails.
it('a skip names its first test and the hook error that caused it, and still fails', () => {
  const skipped = (names: readonly string[]): ItemResult => ({
    ...result(SUITE, []),
    report: {
      success: false,
      errors: [],
      testResults: [
        {
          name: resolve(root, SUITE),
          message: '',
          assertionResults: names.map((fullName) => ({ status: 'skipped', fullName })),
        },
      ],
    },
    hookErrors: [
      { suite: 'locks beside hosted Supabase', error: 'Error: Hook timed out in 60000ms.' },
    ],
  });
  expect(verdictLine(SUITE, skipped(['locks applies', 'locks refuses']))).toBe(
    `db-conformance: verdict failed ${SUITE}: the report says the run failed; ` +
      'skipped (2 of 2 did not run, first: locks applies); no executed assertions; ' +
      'a hook failed in locks beside hosted Supabase: Error: Hook timed out in 60000ms.',
  );
});

it('a hook error alone fails the verdict, beside a passing control', () => {
  const ok = result(SUITE, PASSED);
  expect(verdictLine(SUITE, ok)).toMatch(/^db-conformance: verdict ok /u);
  expect(
    verdictLine(SUITE, { ...ok, hookErrors: [{ suite: 'teardown', error: 'Error: x' }] }),
  ).toBe(`db-conformance: verdict failed ${SUITE}: a hook failed in teardown: Error: x`);
});
