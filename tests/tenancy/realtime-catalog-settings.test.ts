// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The migration owner can write a role-and-database string default; a fresh raw session executes an escaped public send, the application role cannot write the catalog, product connections pin safe quoting, and the static guard refuses the setting migration. The disposable database and its setting row are removed.

import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { applyMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { syntheticMigration } from '../support/prefix-harness.ts';
import { nonPrivateRealtimeSends } from '../support/private-realtime-sends.ts';

const serverUrl = databaseUrlFromEnvironment();
const settingWrite = `insert into pg_catalog.pg_db_role_setting(setdatabase,setrole,setconfig)
  select d.oid, r.oid, '{standard_conforming_strings=off,x=don''t}'::text[]
  from pg_database d, pg_roles r
  where d.datname = current_database() and r.rolname = current_user;`;
const publicSend = String.raw`do $$ begin
  execute 'select realtime.send(\'{}\', \'event\', \'topic\', false)'; end $$;`;
const fixture = syntheticMigration(
  '0001_catalog_probe',
  `create schema ops;
   create table ops.schema_migrations(version text primary key, checksum text);
   create schema realtime;
   create table public.sends(private boolean);
   create function realtime.send(jsonb,text,text,boolean) returns void language sql
     as $$ insert into public.sends values ($4) $$;
   ${settingWrite}`,
);

async function checkNewSessions(db: EmptyDatabase): Promise<void> {
  const url = new URL(serverUrl ?? '');
  url.pathname = `/${db.name}`;
  const fresh = postgres(url.toString(), { max: 1, onnotice() {} });
  const app = postgres(db.appUrl, { max: 1, onnotice() {} });
  const pinned = connectAsAdmin(url.toString());
  try {
    expect(await fresh.unsafe('show standard_conforming_strings')).toEqual([
      { standard_conforming_strings: 'off' },
    ]);
    await fresh.unsafe(publicSend);
    await fresh.unsafe(publicSend.replace('false', 'true'));
    expect(await fresh.unsafe('select private from public.sends order by private')).toEqual([
      { private: false },
      { private: true },
    ]);
    await expect(app.unsafe(settingWrite)).rejects.toMatchObject({ code: '42501' });
    // Product connections explicitly override stored defaults at startup.
    expect(await pinned.execute('show standard_conforming_strings')).toEqual([
      { standard_conforming_strings: 'on' },
    ]);
  } finally {
    await Promise.all([fresh.end(), app.end(), pinned.close()]);
  }
}

async function proveStoredSettings(): Promise<void> {
  const db = await createEmptyDatabase({ part: 'catalog_strings' });
  const server = connectAsAdmin(serverUrl ?? '');
  let oid: number | undefined;
  try {
    const [database] = await db.admin.execute<{ oid: number }>(
      'select oid from pg_database where datname = current_database()',
    );
    oid = database?.oid;
    expect(oid).toBeTypeOf('number');
    // Exercise the real migration runner, including its authority checks.
    expect((await applyMigrations(db.admin, [fixture])).applied).toEqual(['0001_catalog_probe']);
    expect(await db.admin.execute('show standard_conforming_strings')).toEqual([
      { standard_conforming_strings: 'on' },
    ]);
    await checkNewSessions(db);
    // The setting migration must be rejected before opening the later session.
    expect(() => nonPrivateRealtimeSends(settingWrite)).toThrow(/setting storage/u);
  } finally {
    try {
      await db.drop();
      expect(
        await server.execute('select setdatabase from pg_db_role_setting where setdatabase = $1', [
          oid,
        ]),
      ).toEqual([]);
    } finally {
      await server.close();
    }
  }
}

describe.skipIf(serverUrl === undefined)('stored string settings across sessions', () => {
  it(
    'the migration owner can store a default that exposes an escaped public send in a new session',
    proveStoredSettings,
  );
});
