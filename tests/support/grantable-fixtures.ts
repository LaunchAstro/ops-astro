// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from 'vitest';
import { GRANTABLE_KEYS } from '../../packages/core-wire/src/index.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

/** Check all grants, including revoked rows and every business in the fixture database. */
export async function expectGrantableFixtures(
  admin: Pick<AdminConnection, 'execute'>,
): Promise<void> {
  const grants = await admin.execute<{ key: string }>(
    "select distinct collection || ':' || action as key from public.grants",
  );
  expect(grants.length).toBeGreaterThan(0);
  expect(grants.map(({ key }) => key).filter((key) => !GRANTABLE_KEYS.includes(key))).toEqual([]);
}
