// SPDX-License-Identifier: AGPL-3.0-only
// scripts/ci/test-summary.mjs (docs/ci/test-summary.md): the standing results log agents read, and the
// actions logged against its entries.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fixtures, resultsDir, scratch, summarise, tool } from './test-summary-support.ts';

it('gets one JSON line per run pointing to its summary, and one events line when a round is named', () => {
  const out = scratch();
  const events = join(out, 'events.log');
  writeFileSync(events, '');
  const done = summarise(
    out,
    [`check1:124:310:${join(fixtures, 'iso1-log.txt')}:${join(fixtures, 'progress.jsonl')}`],
    [],
    { TEST_RESULTS_EVENTS: events },
  );
  expect(done.status, done.stderr).toBe(0);
  const lines = readFileSync(join(resultsDir(out), 'runs.jsonl'), 'utf8')
    .trim()
    .split('\n');
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0] ?? '')).toEqual({
    schema: 'test-results-log/1',
    id: 'precheck/fixture-run/1970-01-01T00:16:30Z',
    runner: 'precheck',
    project: 'LaunchAstro/ops-astro',
    run: 'fixture-run',
    commit: 'c0ffee',
    start: '1970-01-01T00:16:30Z',
    end: '1970-01-01T00:21:40Z',
    outcome: 'red',
    fail: 1,
    timeout: 1,
    loadOnly: 1,
    unnamed: 0,
    summary: join(out, 'summary.json'),
  });
  expect(readFileSync(events, 'utf8')).toMatch(
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ TEST-RUN precheck fixture-run outcome=red fail=1 timeout=1 loadOnly=1 id=precheck\/fixture-run\/1970-01-01T00:16:30Z summary=\S+summary\.json\n$/u,
  );
});

it('counts a timed-out unit with no test named as unnamed', () => {
  const out = scratch();
  summarise(out, [`iso1:124:3600:${join(fixtures, 'iso1-log.txt')}`]);
  const entry = JSON.parse(readFileSync(join(resultsDir(out), 'runs.jsonl'), 'utf8')) as {
    unnamed: number;
  };
  expect(entry.unnamed).toBe(1);
});

it('shows a red entry with no action as missed, until an action is logged against it', () => {
  const out = scratch();
  summarise(out, [`db1:1:2460:${join(fixtures, 'db1-log.txt')}`]);
  // A green run into the same results log.
  const env = { TEST_RESULTS_DIR: resultsDir(out) };
  const green = ['--runner', 'fast-gate', '--run', 'g1', '--start', '2000', '--end', '2010'];
  summarise(join(out, 'green'), [`audit:0:12:${join(fixtures, 'iso1-log.txt')}`], green, env);
  const missed = tool(['missed'], env);
  expect(missed.status).toBe(1);
  expect(missed.stdout.trim()).toBe('precheck/fixture-run/1970-01-01T00:16:30Z');
  const acted = tool(
    [
      'action',
      'precheck/fixture-run/1970-01-01T00:16:30Z',
      'ticket',
      '--by',
      'ORCH',
      '--ref',
      '#12',
    ],
    env,
  );
  expect(acted.status, acted.stderr).toBe(0);
  const action = JSON.parse(readFileSync(join(resultsDir(out), 'actions.jsonl'), 'utf8')) as Record<
    string,
    unknown
  >;
  expect(action).toMatchObject({
    entry: 'precheck/fixture-run/1970-01-01T00:16:30Z',
    action: 'ticket',
    by: 'ORCH',
    ref: '#12',
  });
  const after = tool(['missed'], env);
  expect(after.status, after.stdout).toBe(0);
  expect(after.stdout.trim()).toBe('');
});

it('refuses an action against an entry the log does not hold, or an unknown action', () => {
  const out = scratch();
  summarise(out, [`db1:1:2460:${join(fixtures, 'db1-log.txt')}`]);
  const env = { TEST_RESULTS_DIR: resultsDir(out) };
  expect(
    tool(['action', 'precheck/nope/x', 'ticket', '--by', 'ORCH', '--ref', '#1'], env).status,
  ).toBe(2);
  expect(
    tool(
      [
        'action',
        'precheck/fixture-run/1970-01-01T00:16:30Z',
        'ignore',
        '--by',
        'ORCH',
        '--ref',
        'x',
      ],
      env,
    ).status,
  ).toBe(2);
});
