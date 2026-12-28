// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: migration 20261208230000 refuses to grant its two sign-in identities anything while an API role is a member of either, directly or through a role between, so no API role takes the read across businesses
//
// #2717: migration 20261208230000 grants its two sign-in identities the read
// across businesses (`ops_astro_sign_in`) and the login columns behind it
// (`ops_astro_sign_in_owner`). Both roles are the cluster's, so either may
// exist before the migration runs, with members. An API role (`anon`,
// `authenticated`, `service_role`) already a member of either, directly or
// through a role between, would take those rights the moment they are
// granted: `anon` could run `ops.sign_in_businesses` and learn every business
// a login belongs to. The migration refuses before any grant rather than
// revoking, so a database's own sign-in login keeps its membership.
//
// Each case plants a membership and runs the migration in one transaction
// that is always rolled back, so nothing planted outlives it.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
  type Migration,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';

const serverUrl = databaseUrlFromEnvironment();
const VERSION = '20261208230000_sign_in_lookup';
const SHIM = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');
const RAN = 'the migration ran';

/** Makes `role` if the cluster has none by that name, in the caller's transaction. */
const roleIfMissing = (role: string): string =>
  `do $$ begin create role ${role} nologin;
   exception when duplicate_object or unique_violation then null; end $$`;

let db: EmptyDatabase;
let migration: Migration;

/** A database migrated up to 20261208230000, with the hosted API roles. */
async function migrateUpTo(): Promise<void> {
  const all = readMigrations('migrations');
  const at = all.findIndex((one) => one.version === VERSION);
  const found = all[at];
  if (found === undefined) throw new Error(`no migration ${VERSION}`);
  migration = found;
  db = await createEmptyDatabase({ part: 'signin_members' });
  await db.admin.transaction(async (execute) => {
    await execute(SHIM);
    // The cluster's API roles, made as hosted-definer-grants makes them (the shim makes
    // `authenticated`): logins, so the role census sorts them as outsiders.
    for (const role of ['anon', 'service_role']) {
      // oxlint-disable-next-line no-await-in-loop -- one role after another
      await execute(
        `do $$ begin create role ${role} login;
         exception when duplicate_object or unique_violation then null; end $$`,
      );
    }
  });
  await applyMigrations(db.admin, all.slice(0, at));
}

/** Plants `plant`, runs 20261208230000, and rolls both back. Resolves to what stopped it. */
async function migrateAfter(plant: readonly string[]): Promise<string> {
  try {
    await db.admin.transaction(async (execute) => {
      await execute(roleIfMissing('ops_astro_sign_in_owner'));
      await execute(roleIfMissing('ops_astro_sign_in'));
      for (const statement of [...plant, ...migration.statements]) {
        // oxlint-disable-next-line no-await-in-loop -- in the file's order
        await execute(statement);
      }
      throw new Error(RAN);
    });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return 'committed';
}

describe.skipIf(serverUrl === undefined)(
  'the sign-in identities take no API role as a member',
  () => {
    beforeAll(async () => {
      await migrateUpTo();
    }, 240_000);

    afterAll(async () => {
      await db?.drop();
    });

    it.each([
      ['anon a member of the sign-in role', 'anon', 'ops_astro_sign_in'],
      ['authenticated a member of the owner', 'authenticated', 'ops_astro_sign_in_owner'],
      ['service_role a member of the sign-in role', 'service_role', 'ops_astro_sign_in'],
    ])('refuses the migration with %s', async (_, api, identity) => {
      expect(await migrateAfter([`grant ${identity} to ${api}`])).toBe(
        `an API role is a member of a sign-in identity: ${api} is a member of ${identity}`,
      );
    });

    it('refuses the migration with anon a member of the owner through a role between', async () => {
      const between = `between_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      expect(
        await migrateAfter([
          `create role ${between} nologin`,
          `grant ops_astro_sign_in_owner to ${between}`,
          `grant ${between} to anon`,
        ]),
      ).toBe(
        'an API role is a member of a sign-in identity: anon is a member of ops_astro_sign_in_owner',
      );
    });

    it('runs the migration with a login of its own a member of the sign-in role', async () => {
      const login = `signin_login_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      expect(
        await migrateAfter([`create role ${login} login`, `grant ops_astro_sign_in to ${login}`]),
      ).toBe(RAN);
    });

    it('runs the migration with no API role a member of either', async () => {
      expect(await migrateAfter([])).toBe(RAN);
    });
  },
);
