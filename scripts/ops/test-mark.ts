// SPDX-License-Identifier: AGPL-3.0-only
//
// The test mark (`ops.installation.test_only`, #319): the owner's word that a
// database holds made-up data only. A made-up installation takes client data
// only while it carries the mark, so what builds a made-up database sets it:
// the seed, the staging reset and db:admit through `made-up-only.ts`, the
// upgrade drill, and the migrated template the tests clone. Nothing that
// touches production does, and production's deploy check refuses it there.

import { TEST_ONLY } from '../../packages/core-records/src/operations/installation-mark.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

/** The one call this needs from the owner connection. */
type Owner = Pick<AdminConnection, 'execute'>;

/**
 * Mark the database `admin` owns. One from before the mark's migration has no
 * column to set and is left alone: the staging reset marks an emptied database
 * first, and the seed it runs after migrating marks it again.
 */
export async function markTestOnly(admin: Owner): Promise<void> {
  const [found] = await admin.execute<{ yes: boolean }>(
    `select exists (select from pg_attribute
        where attrelid = to_regclass('ops.installation') and attname = 'test_only'
          and not attisdropped) as yes`,
  );
  if (found?.yes === true)
    await admin.execute('update ops.installation set test_only = true where not test_only');
}

/**
 * Production's preflight too (#319): why its installation is not on real data,
 * or none. A made-up one refuses client data, so this build would stop the
 * team's work there. One it cannot read may be made-up, so it refuses. The
 * check may run before the test mark's migration, so a missing mark reads off.
 */
export async function installationSigns(admin: Owner): Promise<string[]> {
  const unread = ['its installation could not be read, so it may be made-up'];
  const [there] = await admin.execute<{ yes: boolean }>(
    `select to_regclass('ops.installation') is not null as yes`,
  );
  if (there?.yes !== true) return unread;
  const [row] = await admin.execute<{ mode: string; marked: boolean }>(
    `select mode, ${TEST_ONLY} as marked from ops.installation`,
  );
  if (row === undefined) return unread;
  const signs: string[] = [];
  if (row.mode !== 'real') signs.push('its installation is still made-up, not real');
  if (row.marked) signs.push('its installation carries the test mark');
  return signs;
}
