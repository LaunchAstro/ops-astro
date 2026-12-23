// SPDX-License-Identifier: AGPL-3.0-only
//
// The test mark (`ops.installation.test_only`, #319): the owner's word that a
// database holds made-up data only. A made-up installation takes client data
// only while it carries the mark, so what builds a made-up database sets it:
// the seed, the staging reset and db:admit through `made-up-only.ts`, the
// upgrade drill, and the migrated template the tests clone. Nothing that
// touches production does, and production's deploy check refuses it there.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

/**
 * Mark the database `admin` owns. One from before the mark's migration has no
 * column to set and is left alone: the staging reset marks an emptied database
 * first, and the seed it runs after migrating marks it again.
 */
export async function markTestOnly(admin: Pick<AdminConnection, 'execute'>): Promise<void> {
  const [found] = await admin.execute<{ yes: boolean }>(
    `select exists (select from pg_attribute
        where attrelid = to_regclass('ops.installation') and attname = 'test_only'
          and not attisdropped) as yes`,
  );
  if (found?.yes === true)
    await admin.execute('update ops.installation set test_only = true where not test_only');
}
