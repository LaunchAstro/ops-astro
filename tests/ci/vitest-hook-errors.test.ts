// SPDX-License-Identifier: AGPL-3.0-only
//
// scripts/vitest-unhandled-errors.mjs, the reporter db-conformance adds to each
// suite's vitest run, also writes each describe block's own error (a failed
// `beforeAll`, say) to SUITE_ERRORS_FILE. vitest's JSON report keeps only a
// file's errors, so a describe-level hook that timed out under load left every
// case `skipped` with no reason (staging-hosted-roles, M5 pre-check, 22 Dec 2026).
// A real vitest run over a throwaway file proves it.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { makeScratchSuites, scratchSuitesEnv } from '../support/scratch-suites.ts';

const root = resolve(import.meta.dirname, '../..');

function runFixture(source: string): { errors: unknown; unhandled: string } {
  const directory = makeScratchSuites(root, 'hook-errors');
  const scratch = mkdtempSync(join(tmpdir(), 'hook-errors-'));
  try {
    const suite = join(directory, 'hook.test.ts');
    writeFileSync(suite, source);
    const errorsFile = join(scratch, 'suite-errors.json');
    const countFile = join(scratch, 'unhandled');
    const run = spawnSync(
      process.execPath,
      [
        join(root, 'node_modules/vitest/vitest.mjs'),
        'run',
        `--reporter=${join(root, 'scripts/vitest-unhandled-errors.mjs')}`,
        suite,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          ...scratchSuitesEnv(root, directory),
          CI: 'true',
          SUITE_ERRORS_FILE: errorsFile,
          UNHANDLED_ERRORS_FILE: countFile,
        },
      },
    );
    expect(run.status, run.stdout + run.stderr).not.toBe(null);
    return {
      errors: existsSync(errorsFile) ? JSON.parse(readFileSync(errorsFile, 'utf8')) : undefined,
      unhandled: existsSync(countFile) ? readFileSync(countFile, 'utf8') : 'absent',
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

it('writes the describe block and the first line of its failed beforeAll', () => {
  const { errors, unhandled } = runFixture(`
import { beforeAll, describe, expect, it } from 'vitest';
describe('hosted roles', () => {
  beforeAll(() => { throw new Error('hook-marker roles already exist\\nsecond line'); });
  it('applies', () => expect(1).toBe(1));
});
`);
  expect(errors).toStrictEqual([
    { suite: 'hosted roles', error: 'Error: hook-marker roles already exist' },
  ]);
  expect(unhandled).toBe('0');
});

it('writes an empty list when no block failed', () => {
  const { errors } = runFixture(`
import { describe, expect, it } from 'vitest';
describe('fine', () => { it('passes', () => expect(1).toBe(1)); });
`);
  expect(errors).toStrictEqual([]);
});
