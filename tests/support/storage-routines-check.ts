// SPDX-License-Identifier: AGPL-3.0-only
//
// The API-role check that carries Supabase Storage's reviewed routines (#3893)
// holds two blocks, one from each check it supersedes. The cases that plant
// a route run the block that refuses it, as the runner does: one statement.

import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';

export const STORAGE_ROUTINES_CHECK =
  '20261225074500_api_roles_storage_routines_live_receiver_check';

const [receiver, reach, ...rest] =
  readMigrations('migrations').find(({ version }) => version === STORAGE_ROUTINES_CHECK)
    ?.statements ?? [];
if (receiver === undefined || reach === undefined || rest.length > 0) {
  throw new Error(`${STORAGE_ROUTINES_CHECK} does not hold its two blocks`);
}

/** Policies outside `public` and what the live receiver may run (from 20261221045330). */
export const RECEIVER_CHECK: string = receiver;

/** Reach into `public` that names no API role (from 20261208220000). */
export const INDIRECT_REACH_CHECK: string = reach;
