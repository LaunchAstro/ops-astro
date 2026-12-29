// SPDX-License-Identifier: AGPL-3.0-only
//
// The two API-role checks that carry Supabase Storage's reviewed routines
// (#3893), each the successor of one applied check. The cases that plant a
// route run the check that refuses it, as the runner does.

import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';

const onDisk = readMigrations('migrations');

/** The one block a check holds. */
function blockOf(version: string): string {
  const [block, ...rest] = onDisk.find((m) => m.version === version)?.statements ?? [];
  if (block === undefined || rest.length > 0) throw new Error(`${version} is not one block`);
  return block;
}

/** The first of the two: what a project deployed before them holds sorts below it. */
export const FIRST_STORAGE_ROUTINES_CHECK =
  '20261222130400_api_roles_storage_routines_indirect_reach_check';

/** Reach into `public` that names no API role (successor of 20261208220000). */
export const INDIRECT_REACH_CHECK: string = blockOf(FIRST_STORAGE_ROUTINES_CHECK);

/** Policies outside `public` and what the live receiver may run (successor of 20261221045330). */
export const RECEIVER_CHECK: string = blockOf(
  '20261222130500_api_roles_storage_routines_live_receiver_check',
);
