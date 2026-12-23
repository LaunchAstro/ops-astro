// SPDX-License-Identifier: AGPL-3.0-only
//
// Production's deploy preflight, whole: on production's own address it asks
// the installation as well as the seed's signs, so a made-up production is
// refused. The connection is a stand-in, which reaches no database.

import { afterEach, expect, it, vi } from 'vitest';
import { productionPreflight } from '../../scripts/ops/deploy.ts';

const installation = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));

vi.mock('../../packages/core-records/src/index.ts', async (original) => ({
  ...(await original<typeof import('../../packages/core-records/src/index.ts')>()),
  connectAsAdmin: () => ({
    execute: async (statement: string) =>
      await Promise.resolve(
        // The mark's own subquery is in the same statement as the mode.
        statement.startsWith('select mode')
          ? installation.rows
          : [{ yes: statement.includes(`to_regclass('ops.installation')`), mark: null }],
      ),
    close: async () => {
      await Promise.resolve();
    },
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

function onProduction(): void {
  const production = 'zyxwvutsrqzyxwvutsrq';
  vi.stubEnv('STAGING_PROJECT_REF', 'abcdefghijabcdefghij');
  vi.stubEnv('PRODUCTION_PROJECT_REF', production);
  vi.stubEnv(
    'DATABASE_ADMIN_URL',
    `postgresql://postgres:proof@db.${production}.supabase.co:5432/postgres`,
  );
}

it.each([
  [
    'made-up',
    [{ mode: 'made-up', marked: false }],
    ['its installation is still made-up, not real'],
  ],
  ['no installation', [], ['its installation could not be read, so it may be made-up']],
  ['real', [{ mode: 'real', marked: false }], []],
])('production’s preflight on an installation that reads %s', async (_label, rows, signs) => {
  onProduction();
  installation.rows = rows;
  expect(await productionPreflight()).toStrictEqual(signs);
});
