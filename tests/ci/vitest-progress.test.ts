// SPDX-License-Identifier: AGPL-3.0-only
// scripts/vitest-progress.mjs: one JSON line per file and test as it happens,
// so a run killed at its limit still names the test it was in.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect, it } from 'vitest';

// The reporter's hooks, as vitest calls them (scripts/vitest-progress.mjs).
type Reporter = {
  onInit(ctx: unknown): void;
  onTestModuleStart(module: unknown): void;
  onTestCaseReady(testCase: unknown): void;
  onTestCaseResult(testCase: unknown): void;
  onTestModuleEnd(module: unknown): void;
};
// A plain .mjs with no declaration file, so it is imported by a path value.
const reporterPath = '../../scripts/vitest-progress.mjs';
const { default: Progress } = (await import(reporterPath)) as {
  default: new () => Reporter;
};

const dir = mkdtempSync(join(tmpdir(), 'vitest-progress-'));
const saved = { file: process.env['TEST_PROGRESS_FILE'], part: process.env['SUITE_PART'] };
afterEach(() => {
  process.env['TEST_PROGRESS_FILE'] = saved.file ?? '';
  if (saved.part === undefined) delete process.env['SUITE_PART'];
  else process.env['SUITE_PART'] = saved.part;
});
afterEach(() => rmSync(join(dir, 'p.jsonl'), { force: true }));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const mod = (state: string) => ({ moduleId: '/repo/tests/x/a.test.ts', state: () => state });
const testCase = (fullName: string, result?: unknown) => ({
  module: mod('running'),
  fullName,
  result: () => result,
});
const lines = () =>
  readFileSync(join(dir, 'p.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

it('writes file and test events with the first assertion line, relative to the root', () => {
  process.env['TEST_PROGRESS_FILE'] = join(dir, 'p.jsonl');
  process.env['SUITE_PART'] = '3/18';
  const r = new Progress();
  r.onInit({ config: { root: '/repo' } });
  r.onTestModuleStart(mod('running'));
  r.onTestCaseReady(testCase('a > keeps it'));
  r.onTestCaseResult(testCase('a > keeps it', { state: 'passed' }));
  r.onTestCaseReady(testCase('a > refuses'));
  r.onTestCaseResult(
    testCase('a > refuses', {
      state: 'failed',
      errors: [{ name: 'AssertionError', message: 'expected 1 to be 2\n- Expected\n+ Received' }],
    }),
  );
  r.onTestCaseResult(testCase('a > later', { state: 'skipped' }));
  r.onTestModuleEnd(mod('failed'));
  expect(lines().map(({ t: _t, ...rest }) => rest)).toEqual([
    { event: 'file-start', file: 'tests/x/a.test.ts', part: '3/18' },
    { event: 'test-start', file: 'tests/x/a.test.ts', test: 'a > keeps it' },
    {
      event: 'test-end',
      file: 'tests/x/a.test.ts',
      test: 'a > keeps it',
      result: 'pass',
      assertion: null,
    },
    { event: 'test-start', file: 'tests/x/a.test.ts', test: 'a > refuses' },
    {
      event: 'test-end',
      file: 'tests/x/a.test.ts',
      test: 'a > refuses',
      result: 'fail',
      assertion: 'AssertionError: expected 1 to be 2',
    },
    { event: 'file-end', file: 'tests/x/a.test.ts', result: 'fail' },
  ]);
  expect(typeof lines()[0]?.['t']).toBe('number');
});

it('writes nothing without TEST_PROGRESS_FILE', () => {
  process.env['TEST_PROGRESS_FILE'] = '';
  const r = new Progress();
  r.onTestModuleStart(mod('running'));
  expect(() => readFileSync(join(dir, 'p.jsonl'))).toThrow();
});
