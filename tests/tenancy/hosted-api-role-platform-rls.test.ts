// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261210205614_api_roles_platform_row_security_check.sql',
  import.meta.url,
);
const TABLE = `create schema R_s; grant usage on schema R_s to public;
  create table R_s.objects (id int); alter table R_s.objects owner to R`;
const PARTITION = `create schema R_s; grant usage on schema R_s to public;
  create table R_s.messages (id int) partition by list (id);
  create table R_s.child partition of R_s.messages for values in (1);
  alter table R_s.messages owner to R; alter table R_s.child owner to R;
  alter table R_s.messages enable row level security`;

async function runCheck(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const role = `platform_rls_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

// eslint-disable-next-line max-lines-per-function -- one isolated hosted database's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'API-accessible platform row security',
  () => {
    let db: EmptyDatabase;

    beforeAll(async () => {
      db = await createHostedShapedDatabase('hosted_platform_rls');
    }, 240_000);

    afterAll(async () => {
      await db?.drop();
    });

    it.each([
      ['an anon grant on an outside table', `${TABLE}; grant select on R_s.objects to anon`],
      [
        'an authenticated grant on an outside table',
        `${TABLE}; grant select on R_s.objects to authenticated`,
      ],
      [
        'a service-role grant on an outside table',
        `${TABLE}; grant select on R_s.objects to service_role`,
      ],
      ['a PUBLIC table grant', `${TABLE}; grant select on R_s.objects to public`],
      ['a PUBLIC column grant', `${TABLE}; grant select (id) on R_s.objects to public`],
      [
        'a SET-only member column grant',
        `${TABLE}; create role R_member nologin; grant select (id) on R_s.objects to R_member;
       grant R_member to authenticated with inherit false, set true`,
      ],
      [
        'a directly granted partition whose parent has row security',
        `${PARTITION}; grant select on R_s.child to anon`,
      ],
      [
        'a partitioned table without row security',
        `${PARTITION}; alter table R_s.messages disable row level security;
       grant insert on R_s.messages to anon`,
      ],
      [
        'an API-owned table with its owner ACL revoked',
        `${TABLE}; alter table R_s.objects owner to anon; revoke all on R_s.objects from anon`,
      ],
      [
        'a platform superuser-owned relation',
        `${TABLE}; create role R_platform nologin superuser;
       alter table R_s.objects owner to R_platform;
       set local role R_platform; grant select on R_s.objects to anon; reset role`,
      ],
      [
        'a grant in a schema without USAGE',
        `${TABLE}; revoke usage on schema R_s from public; grant select on R_s.objects to anon`,
      ],
    ])('refuses %s while row security is disabled', async (_, plant) => {
      await expect(runCheck(db, plant)).rejects.toThrow('an API role may reach public through');
    });

    it.each([
      ['the clean migrated catalogue', 'select 1'],
      ['a non-superuser migrator', 'set local role R'],
      ['an unreachable outside table', TABLE],
      [
        'a dropped formerly granted column',
        `${TABLE}; alter table R_s.objects add column removed int; grant select (removed) on R_s.objects to anon; alter table R_s.objects drop column removed`,
      ],
      [
        'an API-readable relation with row security enabled',
        `${TABLE}; alter table R_s.objects enable row level security;
       grant select on R_s.objects to anon, authenticated, service_role`,
      ],
      [
        'a parent-only grant with row security enabled on the parent',
        `${PARTITION}; grant select on R_s.messages to anon`,
      ],
    ])('preserves %s', async (_, plant) => {
      await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
    });

    it('restores the caller search path on a clean check', async () => {
      await expect(
        db.admin.transaction(async (execute) => {
          await execute('set local search_path = public, pg_catalog');
          await execute(readFileSync(CHECK, 'utf8'));
          const [row] = await execute<{ path: string }>(
            `select current_setting('search_path') as path`,
          );
          expect(row?.path).toBe('public, pg_catalog');
          throw new Error('the migration ran');
        }),
      ).rejects.toThrow(/^the migration ran$/u);
    });

    it('leaves a database with no API roles unchanged', async () => {
      const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const check = readFileSync(CHECK, 'utf8').replaceAll(
        /\b(anon|authenticated|service_role)\b/gu,
        `$1${absent}`,
      );
      await expect(
        runCheck(db, `${TABLE}; grant select on R_s.objects to public`, check),
      ).rejects.toThrow(/^the migration ran$/u);
    });
  },
);
