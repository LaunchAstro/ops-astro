// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { unpackHead } from '../support/head-archive.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const NAMED = 'tests/api/live-task-frame-no-identifier-review.test.ts';

it('the dedicated task-frame proof fails when notification frames export the task identifier', () => {
  const snapshot = unpackHead(ROOT, 'sol-ow001-frame-mutation-');
  try {
    const file = join(snapshot, 'apps/api/app.ts');
    const source = readFileSync(file, 'utf8');
    const before =
      "else if (signal !== 'check') await stream.writeSSE({ event: signal, data: '' });";
    const after =
      "else if (signal !== 'check') await stream.writeSSE({ event: signal, data: taskId });";
    expect(source.split(before)).toHaveLength(2);
    writeFileSync(file, source.replace(before, after));
    const run = spawnSync(
      process.execPath,
      [join(snapshot, 'node_modules/vitest/vitest.mjs'), 'run', NAMED, '--reporter=verbose'],
      {
        cwd: snapshot,
        env: process.env,
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    expect(run.error).toBeUndefined();
    expect(run.stdout + run.stderr).toContain(
      'a dedicated task stream frame carries no task or client identifier',
    );
    expect(
      run.status,
      'The named proof must go red when every later notification frame carries the protected task identifier.',
    ).not.toBe(0);
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}, 40_000);
