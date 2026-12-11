// SPDX-License-Identifier: AGPL-3.0-only

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(
  process.env['DATABASE_URL'] === undefined || process.env['DATABASE_ADMIN_URL'] === undefined,
).each([1, 2, 3])(
  'the named service-stop proof passes with the documented two database URLs, sample %i',
  () => {
    // The three samples ran in 43 s alone. Each gets a separate budget so
    // their process startup and database work do not share a 60 s clock.
    const run = spawnSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        'tests/ci/named-service-stop-reaches-database.test.ts',
        '--maxWorkers=2',
      ],
      {
        cwd: join(import.meta.dirname, '../..'),
        encoding: 'utf8',
        env: { ...process.env },
        timeout: 110_000,
      },
    );
    expect(run.error, `${run.stdout}\n${run.stderr}`).toBeUndefined();
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  },
  120_000,
);
