// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Parallel reset files use a different PostgreSQL system identifier; serial conformance keeps its measured fixture cluster.
import { it, expect } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { onDatabase, serverUrl, stagingResetHooks } from './s0-1-staging-reset.fixture.ts';

stagingResetHooks();

it.skipIf(serverUrl === undefined)(
  'uses a private PostgreSQL cluster when files can run in parallel',
  async () => {
    const parent = connectAsAdmin(databaseUrlFromEnvironment()!);
    try {
      const [configured] = await parent.execute<{ id: string }>(
        'select system_identifier::text as id from pg_control_system()',
      );
      const [reset] = await onDatabase((admin) =>
        admin.execute<{ id: string }>(
          'select system_identifier::text as id from pg_control_system()',
        ),
      );
      expect(reset?.id).toBeDefined();
      expect(configured?.id).toBeDefined();
      expect(reset?.id === configured?.id).toBe(process.env['SUITE_PART'] !== undefined);
    } finally {
      await parent.close();
    }
  },
);
