// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from 'vitest';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from './fresh-database.ts';

/** Check the fixture's actual connection, including any database-factory override. */
export async function expectFixtureCluster(fixture: AdminConnection): Promise<void> {
  const parent = connectAsAdmin(databaseUrlFromEnvironment()!);
  try {
    const [configured] = await parent.execute<{ id: string }>(
      'select system_identifier::text as id from pg_control_system()',
    );
    const [actual] = await fixture.execute<{ id: string }>(
      'select system_identifier::text as id from pg_control_system()',
    );
    expect(configured?.id).toMatch(/^\d+$/u);
    expect(actual?.id).toMatch(/^\d+$/u);
    if (process.env['SUITE_PART'] === undefined) {
      expect(actual?.id).not.toBe(configured?.id);
    } else {
      expect(actual?.id).toBe(configured?.id);
    }
  } finally {
    await parent.close();
  }
}
