// SPDX-License-Identifier: AGPL-3.0-only
//
// What `db-conformance` prints for a run item's failed tests, from that item's
// vitest JSON report (scripts/db-conformance-detail.ts). Each item has its
// own detail budget, so a split suite's first part failing many times cannot
// leave the parts after it with no test named (22 Dec 2026: d06-generated
// parts 3 to 18 each ended `verdict failed` with nothing named, because part 1
// had spent the run's one budget). Past the budget, each failed test is still
// named on a line of its own.

import { expect, it } from 'vitest';
import { failureDetail } from '../../scripts/db-conformance-detail.ts';

const SUITE = 'tests/acceptance/d06-generated.test.ts';
const keep = (text: string): string => text;

/** A report of `count` failed tests, each failing with a message `size` characters long. */
const failing = (prefix: string, count: number, size: number) => ({
  testResults: [
    {
      assertionResults: Array.from({ length: count }, (_, index) => ({
        status: 'failed',
        fullName: `${prefix} case ${String(index)}`,
        failureMessages: [`AssertionError: ${prefix}-first-assertion ${'x'.repeat(size)}`],
      })),
    },
  ],
});

it('a later part names its failed test after an earlier part spent its own budget', () => {
  const first = failureDetail(failing('part-one', 12, 20_000), SUITE, '1/18', keep);
  expect(first.join('\n').length).toBeGreaterThan(16_000);
  const ninth = failureDetail(failing('part-nine', 1, 100), SUITE, '9/18', keep).join('\n');
  expect(ninth).toContain(`db-conformance: failed assertion in ${SUITE} [9/18]`);
  expect(ninth).toContain('part-nine case 0');
  expect(ninth).toContain('AssertionError: part-nine-first-assertion');
});

it('past the budget every further failed test is still named, and the detail stays bounded', () => {
  const lines = failureDetail(failing('bounded', 6, 20_000), SUITE, undefined, keep);
  const text = lines.join('\n');
  expect(text).toContain('db-conformance: assertion detail truncated.');
  for (let index = 0; index < 6; index += 1)
    expect(text).toContain(`bounded case ${String(index)}`);
  expect(
    lines.filter((line) => line.startsWith('db-conformance: failed test past the detail budget')),
  ).toHaveLength(1);
  expect(text.length).toBeLessThan(17_000);
});

it('passes every line through the redaction it is given', () => {
  const report = failing('secret-holding', 1, 10);
  const lines = failureDetail(report, SUITE, undefined, (text) =>
    text.replaceAll('secret-holding', '[redacted]'),
  );
  expect(lines.join('\n')).not.toContain('secret-holding');
  expect(lines.join('\n')).toContain('[redacted] case 0');
});

it('prints nothing for a report with no failed test', () => {
  const passed = { testResults: [{ assertionResults: [{ status: 'passed', fullName: 'ok' }] }] };
  expect(failureDetail(passed, SUITE, undefined, keep)).toStrictEqual([]);
});
