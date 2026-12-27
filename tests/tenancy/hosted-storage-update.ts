// SPDX-License-Identifier: AGPL-3.0-only
//
// #3893: Supabase updated Storage under the deployed project. The cases that
// `hosted-migrations.test.ts` runs, on its hosted database, before and after
// the check that carries the reviewed routines.

import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import {
  applyMigrations,
  type Migration,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { syntheticMigration } from '../support/prefix-harness.ts';
import {
  FIRST_STORAGE_ROUTINES_CHECK,
  INDIRECT_REACH_CHECK,
  RECEIVER_CHECK,
} from '../support/storage-routines-check.ts';
import { definerPlants } from './hosted-receiver-mutations.ts';

// #3893: what Supabase's own update of 25 December 2026 made of them.
const STORAGE_UPDATE = readFileSync(
  new URL('../support/hosted-storage-83.sql', import.meta.url),
  'utf8',
);

/**
 * Deploys all that came before the reviewed checks and returns what it applied.
 * Then Supabase updates Storage, and the two checks the project holds refuse
 * any next migration, each until its own reviewed replacement comes with it.
 */
export async function proveStorageUpdate(
  admin: AdminConnection,
  asPlatform: (sql: string) => void,
  migrations: readonly Migration[],
): Promise<readonly string[]> {
  const before = migrations.filter(({ version }) => version < FIRST_STORAGE_ROUTINES_CHECK);
  const { applied } = await applyMigrations(admin, before);
  asPlatform(STORAGE_UPDATE);
  const next = syntheticMigration('20991231000000_next_release', 'select 1;');
  await expect(applyMigrations(admin, [...before, next])).rejects.toThrow(
    /20261208220000_api_roles_indirect_reach_check, .* refused: an API role may reach public through a security definer routine/u,
  );
  const first = migrations.filter(({ version }) => version === FIRST_STORAGE_ROUTINES_CHECK);
  await expect(applyMigrations(admin, [...before, ...first, next])).rejects.toThrow(
    /20261221045330_api_roles_outside_public_policies_live_receiver_check, .* refused: .*outside its receive-only profile/u,
  );
  return applied;
}

/** The receiver check as applied before #3893, which knows Storage's migration 73 alone. */
const supersededReceiverCheck = readFileSync(
  'migrations/20261221045330_api_roles_outside_public_policies_live_receiver_check.sql',
  'utf8',
);

// As the runner's role: a check reads what it may act as. Each case is rolled back.
const asRunner = (plant: string, check: string): string =>
  `begin; ${plant}; set session authorization postgres; ${check}; rollback;`;

/** #3893: Storage's definers pass as reviewed, and in no other shape. */
export function judgesStorageDefiners(asPlatform: (sql: string, refused?: string) => void): void {
  for (const check of [RECEIVER_CHECK, INDIRECT_REACH_CHECK]) {
    asPlatform(asRunner('select 1', check));
  }
  asPlatform(asRunner('select 1', supersededReceiverCheck), 'outside its receive-only profile');
  for (const plant of definerPlants) {
    asPlatform(asRunner(plant, INDIRECT_REACH_CHECK), 'through a security definer routine');
  }
}
