// SPDX-License-Identifier: AGPL-3.0-only
// scripts/ci/test-summary.mjs (docs/ci/test-summary.md): the bug ticket an agent writes for a real failure
// (NATHAN-TEST-RESULTS points 11-15).
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fixtures, scratch, summarise, resultsDir, script } from './test-summary-support.ts';

const setup = () => {
  const out = scratch();
  summarise(out, [`db1:1:2460:${join(fixtures, 'db1-log.txt')}`]);
  const bin = scratch();
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
echo "$*" >> "${join(bin, 'calls.log')}"
case "$1 $2" in
"issue list") echo '[]' ;;
"issue create") cat > "${join(bin, 'body.txt')}"; echo "https://github.com/o/r/issues/90" ;;
esac
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const ticket = (args: string[]) =>
    spawnSync(
      process.execPath,
      [
        script,
        'ticket',
        join(out, 'summary.json'),
        'tests/ci/staging-reset-keeps-ended-session-times.test.ts',
        '--repo',
        'o/r',
        '--by',
        'ORCH',
        ...args,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env['PATH']}`,
          TEST_RESULTS_DIR: resultsDir(out),
        },
      },
    );
  return { out, bin, ticket };
};
const full = [
  '--severity',
  'major',
  '--reason',
  'staging reset loses session end times: data',
  '--section',
  'database',
  '--check',
  'tests/ci/staging-reset-keeps-ended-session-times.test.ts:26',
  '--code',
  'scripts/ops/staging-reset.mjs:140',
];

it('records type, severity with its reason, section, both locations, cause, test, assertion, commit and log', () => {
  const { out, bin, ticket } = setup();
  const done = ticket([
    ...full,
    '--cause',
    'the reset stops while migrating when the pool is busy',
  ]);
  expect(done.status, done.stderr).toBe(0);
  const body = readFileSync(join(bin, 'body.txt'), 'utf8');
  for (const field of [
    'Type: bug',
    'Severity: major (staging reset loses session end times: data)',
    'Section: database',
    'Failing check: tests/ci/staging-reset-keeps-ended-session-times.test.ts:26',
    'Code under test: scripts/ops/staging-reset.mjs:140',
    'Cause: the reset stops while migrating when the pool is busy',
    'Failing test: staging reset puts each carried subject-session ending back with the time it had',
    'First assertion: AssertionError: precondition: the first reset finishes',
    'Commit: c0ffee',
    'Full log: ',
  ])
    expect(body).toContain(field);
  expect(body).not.toMatch(/\/(Users|home|private)\//u);
  expect(readFileSync(join(bin, 'calls.log'), 'utf8')).toContain(
    '--label test-red,type: bug,area: database,severity:major',
  );
  const action = JSON.parse(readFileSync(join(resultsDir(out), 'actions.jsonl'), 'utf8')) as Record<
    string,
    unknown
  >;
  expect(action).toMatchObject({
    entry: 'precheck/fixture-run/1970-01-01T00:16:30Z',
    action: 'ticket',
    by: 'ORCH',
    ref: '#90',
  });
});

it('says plainly when the cause is not yet found, with what was checked', () => {
  const { bin, ticket } = setup();
  expect(
    ticket([...full, '--cause-not-found', 'reran alone: still red; pool size unchanged']).status,
  ).toBe(0);
  expect(readFileSync(join(bin, 'body.txt'), 'utf8')).toContain(
    'Cause: cause not yet found. Checked: reran alone: still red; pool size unchanged',
  );
});

it('refuses a ticket with no cause, no severity reason, or no locations', () => {
  const { ticket } = setup();
  expect(ticket(full).status).toBe(2);
  expect(
    ticket([
      '--severity',
      'major',
      '--section',
      'database',
      '--check',
      'a:1',
      '--code',
      'b:2',
      '--cause',
      'x',
    ]).status,
  ).toBe(2);
  expect(
    ticket(['--severity', 'minor', '--reason', 'r', '--section', 'database', '--cause', 'x'])
      .status,
  ).toBe(2);
});

it('types a stale test as a test bug, minor', () => {
  const { bin, ticket } = setup();
  const done = ticket([
    '--test-bug',
    '--severity',
    'minor',
    '--reason',
    'the test reads a message changed on purpose in #3601',
    '--section',
    'tests',
    '--check',
    'tests/ci/x.test.ts:1',
    '--code',
    'scripts/x.mjs:1',
    '--cause',
    'stale wording',
  ]);
  expect(done.status, done.stderr).toBe(0);
  expect(readFileSync(join(bin, 'body.txt'), 'utf8')).toContain(
    'Type: bug (test bug: the test itself is at fault)',
  );
  expect(readFileSync(join(bin, 'calls.log'), 'utf8')).toContain('test-bug');
});

it('gives a security finding section and type only, with no severity and no detail beyond the test name', () => {
  const { bin, ticket } = setup();
  const done = ticket([
    '--security',
    '--section',
    'access',
    '--cause',
    'secret detail that must stay private',
  ]);
  expect(done.status, done.stderr).toBe(0);
  const body = readFileSync(join(bin, 'body.txt'), 'utf8');
  expect(body).toContain(
    'Failing test: staging reset puts each carried subject-session ending back with the time it had',
  );
  expect(body).toContain('Section: access');
  for (const hidden of [
    'secret detail',
    'Severity',
    'First assertion',
    'AssertionError',
    'Commit',
    'Code under test',
  ])
    expect(body).not.toContain(hidden);
  const calls = readFileSync(join(bin, 'calls.log'), 'utf8');
  expect(calls).toContain('--label test-red,type: bug,area: access');
  expect(calls).not.toContain('severity');
});
