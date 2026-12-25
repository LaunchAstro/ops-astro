// SPDX-License-Identifier: AGPL-3.0-only
// scripts/ci/test-summary.mjs (docs/ci/test-summary.md): every red reaches a ticket, and a failed report
// is itself a failure.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fixtures, scratch, summarise, read, fakeGh, script } from './test-summary-support.ts';

const report = (summaryDir: string, env: Record<string, string>) =>
  spawnSync(
    process.execPath,
    [script, 'report', join(summaryDir, 'summary.json'), '--repo', 'o/r', '--label', 'test-red'],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${env['BIN']}:${process.env['PATH']}`, ...env },
    },
  );

// The whole text an automatic report sends: nothing else from the summary is in it.
const reported = (key: string, result: string) =>
  [
    'Opened from an M5 test run, for an agent to pick up (docs/ci/test-summary.md). ' +
      'Results-log entry: precheck/fixture-run/1970-01-01T00:16:30Z.',
    '',
    `- What failed: ${key}`,
    `- Result: ${result}`,
  ].join('\n');

it('comments on the open issue for a test, and opens one for a test with none', () => {
  const out = scratch();
  summarise(out, [`db1:1:2460:${join(fixtures, 'db1-log.txt')}`]);
  const bin = fakeGh(scratch());
  writeFileSync(
    join(bin, 'open.json'),
    JSON.stringify([
      { number: 12, title: 'test red: tests/operations/s0-5-effect-metadata.test.ts' },
    ]),
  );
  const done = report(out, {
    BIN: bin,
    FAKE_GH_OPEN: join(bin, 'open.json'),
    FAKE_GH_LOG: join(bin, 'calls.log'),
    FAKE_GH_FAIL: '',
  });
  expect(done.status, done.stderr).toBe(0);
  expect(read(out).reports).toEqual([
    {
      key: 'tests/operations/s0-5-effect-metadata.test.ts',
      result: 'commented',
      issue: 12,
      error: null,
    },
    {
      key: 'tests/ci/staging-reset-keeps-ended-session-times.test.ts',
      result: 'opened',
      issue: 77,
      error: null,
    },
  ]);
  const calls = readFileSync(join(bin, 'calls.log'), 'utf8');
  expect(calls).toContain('issue create');
  expect(calls).toContain('test red: tests/ci/staging-reset-keeps-ended-session-times.test.ts');
  expect(calls).toContain('--label test-red,type: bug');
  expect(readFileSync(join(bin, 'body.txt'), 'utf8')).toBe(
    reported('tests/ci/staging-reset-keeps-ended-session-times.test.ts', 'red'),
  );
});

it('reports a unit that ran out of time by its name and `timeout` only', () => {
  const out = scratch();
  summarise(out, [`iso1:124:3600:${join(fixtures, 'iso1-log.txt')}`]);
  const bin = fakeGh(scratch());
  writeFileSync(join(bin, 'open.json'), JSON.stringify([{ number: 12, title: 'test red: iso1' }]));
  const done = report(out, {
    BIN: bin,
    FAKE_GH_OPEN: join(bin, 'open.json'),
    FAKE_GH_LOG: join(bin, 'calls.log'),
    FAKE_GH_FAIL: '',
  });
  expect(done.status, done.stderr).toBe(0);
  expect(read(out).reports).toEqual([{ key: 'iso1', result: 'commented', issue: 12, error: null }]);
  expect(readFileSync(join(bin, 'body.txt'), 'utf8')).toBe(reported('iso1', 'timeout'));
});

it('opens no ticket for a load-only red: it gets its one solo rerun first', () => {
  const out = scratch();
  summarise(out, [
    `check1:124:310:${join(fixtures, 'iso1-log.txt')}:${join(fixtures, 'progress.jsonl')}`,
  ]);
  const bin = fakeGh(scratch());
  writeFileSync(join(bin, 'open.json'), '[]');
  const done = report(out, {
    BIN: bin,
    FAKE_GH_OPEN: join(bin, 'open.json'),
    FAKE_GH_LOG: join(bin, 'calls.log'),
    FAKE_GH_FAIL: '',
  });
  expect(done.status, done.stderr).toBe(0);
  expect(read(out).reports).toEqual([
    { key: 'tests/b/fails.test.ts', result: 'opened', issue: 77, error: null },
    {
      key: 'tests/acceptance/d06-generated.test.ts',
      result: 'rerun-first',
      issue: null,
      error: null,
    },
  ]);
});

it('records a report that failed as a failure, and exits 1', () => {
  const out = scratch();
  summarise(out, [`iso1:124:3600:${join(fixtures, 'iso1-log.txt')}`]);
  const bin = fakeGh(scratch());
  writeFileSync(join(bin, 'open.json'), '[]');
  const done = report(out, {
    BIN: bin,
    FAKE_GH_OPEN: join(bin, 'open.json'),
    FAKE_GH_LOG: join(bin, 'calls.log'),
    FAKE_GH_FAIL: '1',
  });
  expect(done.status).toBe(1);
  const summary = read(out);
  expect(summary.reports).toEqual([
    { key: 'iso1', result: 'failed', issue: null, error: expect.stringContaining('HTTP 403') },
  ]);
  expect(summary.outcome).toBe('red');
  expect(readFileSync(join(out, 'summary.md'), 'utf8')).toContain('report failed');
});

it('sends nothing for a green run', () => {
  const out = scratch();
  summarise(out, [`audit:0:12:${join(fixtures, 'iso1-log.txt')}`]);
  const bin = fakeGh(scratch());
  writeFileSync(join(bin, 'open.json'), '[]');
  const done = report(out, {
    BIN: bin,
    FAKE_GH_OPEN: join(bin, 'open.json'),
    FAKE_GH_LOG: join(bin, 'calls.log'),
    FAKE_GH_FAIL: '',
  });
  expect(done.status, done.stderr).toBe(0);
  expect(read(out).reports).toEqual([]);
});
