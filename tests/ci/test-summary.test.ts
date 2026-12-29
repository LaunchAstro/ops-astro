// SPDX-License-Identifier: AGPL-3.0-only
// scripts/ci/test-summary.mjs (docs/ci/test-summary.md): every M5 test run leaves one summary naming the
// failing test and its first assertion, and the test a limit ended.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fixtures, scratch, summarise, read } from './test-summary-support.ts';

it('records the commit, the times and the load at start and at peak', () => {
  const out = scratch();
  const done = summarise(out, [
    `check1:124:310:${join(fixtures, 'iso1-log.txt')}:${join(fixtures, 'progress.jsonl')}`,
  ]);
  expect(done.status, done.stderr).toBe(0);
  const summary = read(out);
  expect(summary).toMatchObject({
    schema: 'test-summary/1',
    runner: 'precheck',
    run: 'fixture-run',
    commit: 'c0ffee',
    start: '1970-01-01T00:16:30Z',
    end: '1970-01-01T00:21:40Z',
    seconds: 310,
    loadStart: 2.1,
    loadPeak: 17.2,
    outcome: 'red',
  });
});

it('gives each file its result and time, and a failure its first failing test and assertion', () => {
  const out = scratch();
  summarise(out, [
    `check1:124:310:${join(fixtures, 'iso1-log.txt')}:${join(fixtures, 'progress.jsonl')}`,
  ]);
  const [passes, fails] = read(out).files;
  expect(passes).toEqual({
    file: 'tests/a/passes.test.ts',
    part: null,
    unit: 'check1',
    result: 'pass',
    seconds: 3,
    test: null,
    assertion: null,
    loadOnly: false,
  });
  expect(fails).toEqual({
    file: 'tests/b/fails.test.ts',
    part: null,
    unit: 'check1',
    result: 'fail',
    seconds: 10,
    test: 'fails > refuses a stranger',
    assertion: 'AssertionError: expected { ok: true } to match object { refused: true }',
    loadOnly: false,
  });
});

it('names the test that was running when the limit ended the file, and marks it load-only over 16', () => {
  const out = scratch();
  summarise(out, [
    `check1:124:310:${join(fixtures, 'iso1-log.txt')}:${join(fixtures, 'progress.jsonl')}`,
  ]);
  expect(read(out).files[2]).toEqual({
    file: 'tests/acceptance/d06-generated.test.ts',
    part: '3/18',
    unit: 'check1',
    result: 'timeout',
    seconds: 200,
    test: 'd06 > case 42 keeps the session',
    assertion: null,
    loadOnly: true,
  });
});

it('writes a short Markdown view beside the JSON', () => {
  const out = scratch();
  summarise(out, [
    `check1:124:310:${join(fixtures, 'iso1-log.txt')}:${join(fixtures, 'progress.jsonl')}`,
  ]);
  const md = readFileSync(join(out, 'summary.md'), 'utf8');
  expect(md).toContain('red');
  expect(md).toContain('c0ffee');
  expect(md).toContain('fails > refuses a stranger');
  expect(md).toContain('d06 > case 42 keeps the session');
  expect(md).toContain('load-only');
});

it("reads db-conformance's verdicts, times and first assertions", () => {
  const out = scratch();
  const done = summarise(out, [`db1:1:2460:${join(fixtures, 'db1-log.txt')}`]);
  expect(done.status, done.stderr).toBe(0);
  const { files, units } = read(out);
  expect(files.map((f) => [f.file, f.part, f.result, f.seconds])).toEqual([
    ['tests/acceptance/d06-generated.test.ts', '15/18', 'pass', 1190.9],
    ['tests/operations/s0-5-effect-metadata.test.ts', null, 'fail', 6.8],
    ['tests/ci/staging-reset-keeps-ended-session-times.test.ts', null, 'fail', 4],
  ]);
  expect(files[2]).toMatchObject({
    test: 'staging reset puts each carried subject-session ending back with the time it had',
    assertion: 'AssertionError: precondition: the first reset finishes',
  });
  expect(units).toEqual([
    expect.objectContaining({
      unit: 'db1',
      result: 'fail',
      exit: 1,
      seconds: 2460,
      step: 'database conformance 1/12',
    }),
  ]);
});

it('counts a failed assertion as a failure when the limit ended the run before its verdict', () => {
  const out = scratch();
  summarise(out, [`night:124:14402:${join(fixtures, 'night-timeout-log.txt')}`]);
  expect(read(out).files).toEqual([
    expect.objectContaining({
      file: 'tests/acceptance/d06-generated.test.ts',
      part: '1/18',
      result: 'fail',
      test: 'D06: every operation lists exactly the operations whose positive body carries record fields',
      assertion: 'Error: d06: review.record_run_review has no recipe',
    }),
  ]);
});

it('names the step a timed-out unit was in', () => {
  const out = scratch();
  summarise(out, [`iso1:124:3600:${join(fixtures, 'iso1-log.txt')}`]);
  expect(read(out).units[0]).toMatchObject({
    unit: 'iso1',
    result: 'timeout',
    exit: 124,
    step: 'isolation suites 1/3',
  });
});

it('is a pass only when every unit passed', () => {
  const out = scratch();
  summarise(out, [`audit:0:12:${join(fixtures, 'iso1-log.txt')}`]);
  expect(read(out).outcome).toBe('pass');
});
