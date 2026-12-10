// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { syntheticMigration } from '../support/prefix-harness.ts';

const onDisk = readMigrations('migrations');
const shim = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');

describe.skipIf(databaseUrlFromEnvironment() === undefined)('reach at migration commit', () => {
  let db: EmptyDatabase | undefined;

  afterEach(async () => {
    await db?.drop();
    db = undefined;
  });

  it('rolls back a fresh hosted install when a later migration grants PUBLIC a public table', async () => {
    db = await createEmptyDatabase({ part: 'reach_fresh' });
    await db.admin.execute(shim);
    await db.admin.execute(`
      do $$ begin
        if not exists (select from pg_roles where rolname = 'anon') then
          create role anon nologin;
        end if;
        if not exists (select from pg_roles where rolname = 'service_role') then
          create role service_role nologin;
        end if;
      end $$;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    `);
    const outcome = await applyMigrations(db.admin, [
      ...onDisk,
      syntheticMigration('9001_later_public_grant', 'grant select on public.businesses to public'),
    ]).catch((error: unknown) => error);
    const [left] = await db.admin.execute<{ ledger: string | null; businesses: string | null }>(
      `select to_regclass('ops.schema_migrations')::text as ledger,
              to_regclass('public.businesses')::text as businesses`,
    );

    expect({
      message: outcome instanceof Error ? outcome.message : 'run committed',
      ...left,
    }).toEqual({
      message:
        'migrate: reach check 20261208150000_api_roles_reach_check, run again after ' +
        '9001_later_public_grant, refused: an API role may reach public through a grant to PUBLIC. ' +
        'Nothing was applied; the database is still without any migration.',
      ledger: null,
      businesses: null,
    });
  }, 240_000);
});
