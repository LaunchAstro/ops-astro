// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = readFileSync(
  new URL(
    '../../migrations/20261221045330_api_roles_outside_public_policies_live_receiver_check.sql',
    import.meta.url,
  ),
  'utf8',
);
const MISSING_RECEIVE =
  'Live receiver reachability check failed: receiver lacks realtime USAGE or messages SELECT';

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'live receiver catalogue check without caller access',
  () => {
    let db: EmptyDatabase;

    beforeAll(async () => {
      db = await createHostedShapedDatabase('receiver_check_caller');
    }, 240_000);

    afterAll(async () => {
      await db?.drop();
    });

    async function checkAsRestrictedCaller(plant: string) {
      await db.admin.transaction(async (execute) => {
        await execute(plant);
        await execute(`set local session authorization ${db.restrictedRole}`);
        await execute(CHECK);
        throw new Error('the check passed');
      });
    }

    it('checks the receiver without giving the caller realtime USAGE or messages SELECT', async () => {
      const rows = await db.admin.execute<{ schema_access: boolean; table_access: boolean }>(
        `select has_schema_privilege($1, n.oid, 'USAGE') as schema_access,
                has_table_privilege($1, c.oid, 'SELECT') as table_access
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'realtime' and c.relname = 'messages'`,
        [db.restrictedRole],
      );
      expect(rows).toEqual([{ schema_access: false, table_access: false }]);
      await expect(checkAsRestrictedCaller('select 1')).rejects.toThrow(/^the check passed$/u);
    });

    it.each([
      ['schema USAGE', 'revoke usage on schema realtime from ops_astro_live_receiver'],
      ['messages SELECT', 'revoke select on realtime.messages from ops_astro_live_receiver'],
      [
        'rights on a different schema and messages table',
        `revoke usage on schema realtime from ops_astro_live_receiver;
         revoke select on realtime.messages from ops_astro_live_receiver;
         create schema receiver_shadow;
         create table receiver_shadow.messages(id integer);
         grant usage on schema receiver_shadow to ops_astro_live_receiver;
         grant select on receiver_shadow.messages to ops_astro_live_receiver`,
      ],
    ])('refuses missing exact receiver rights despite %s', async (_, plant) => {
      await expect(checkAsRestrictedCaller(plant)).rejects.toThrow(MISSING_RECEIVE);
    });
  },
);
