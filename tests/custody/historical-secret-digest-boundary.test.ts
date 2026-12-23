// SPDX-License-Identifier: AGPL-3.0-only
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { canonicalPayload } from '../../packages/core-digest/src/index.ts';
import { HISTORICAL_SECRET_DOMAIN } from '../../packages/core-commands/src/authority/historical-secret-digest.ts';
import { secretDigestCutoff } from '../../scripts/ops/secret-digest-migration.ts';

const run = promisify(execFile);

describe('historical secret migration input boundary', () => {
  it('uses a MAC input that cannot begin canonical JSON', () => {
    expect(HISTORICAL_SECRET_DOMAIN[0]).toBe('o');
    const jsonStarts = /^[[{"\d\-tfn]/u;
    expect(jsonStarts.test(HISTORICAL_SECRET_DOMAIN)).toBe(false);
    for (const value of [null, true, false, 0, -1, 1.1, '', HISTORICAL_SECRET_DOMAIN, [], {}]) {
      expect(jsonStarts.test(canonicalPayload(value))).toBe(true);
    }
    expect(() => JSON.parse(`${HISTORICAL_SECRET_DOMAIN}${'a'.repeat(64)}`)).toThrow();
  });

  it.each([
    undefined,
    '',
    'yesterday',
    '2026-02-30T00:00:00.000Z',
    '2999-01-01T00:00:00.000Z',
    '2026-01-01',
    '2026-01-01T00:00:00.000+00:00',
  ])('refuses a missing, invalid or future cutoff (%s)', (cutoff) => {
    expect(() => secretDigestCutoff(cutoff)).toThrow(/SECRET_DIGEST_CUTOFF/u);
  });

  it('keeps a valid explicit cutoff unchanged', () => {
    expect(secretDigestCutoff('2026-01-01T00:00:00.000Z')).toBe('2026-01-01T00:00:00.000Z');
  });

  it('refuses CLI arguments and does not print supplied key or URL material', async () => {
    const marker = 'synthetic-do-not-log';
    const outcome = await run(process.execPath, ['scripts/ops/migrate-secret-digests.ts', marker], {
      env: {
        PATH: process.env['PATH'],
        DATABASE_ADMIN_URL: marker,
        DELEGATION_CREDENTIAL_KEYS: marker,
      },
    }).then(
      () => ({ stdout: 'unexpected success', stderr: '' }),
      (error: unknown) => {
        const result = error as { stdout: string; stderr: string };
        return { stdout: result.stdout, stderr: result.stderr };
      },
    );
    expect(outcome.stdout).toBe('');
    expect(outcome.stderr.includes(marker)).toBe(false);
    expect(outcome.stderr).toContain('secret-digest-migration: refused');
  });
});
