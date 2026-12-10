// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';

const ROLE = 'ops_astro_live_receiver';
const schemas = ['public', 'storage', 'realtime'];

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a live receiver holds only private receive access',
  () => {
    let db: RealtimeDatabase;
    beforeAll(async () => {
      db = await createRealtimeDatabase('live_receiver');
    }, 240_000);
    afterAll(async () => {
      await db?.drop();
    });

    it('is a non-login role without administrative attributes or memberships', async () => {
      const rows = await db.admin.execute(
        `select rolcanlogin, rolsuper, rolbypassrls,
      rolcreaterole, rolcreatedb, rolreplication, rolinherit from pg_roles where rolname = $1`,
        [ROLE],
      );
      expect(rows).toEqual([
        {
          rolcanlogin: false,
          rolsuper: false,
          rolbypassrls: false,
          rolcreaterole: false,
          rolcreatedb: false,
          rolreplication: false,
          rolinherit: false,
        },
      ]);
      expect(
        await db.admin.execute(
          `select 1 from pg_auth_members where member =
      (select oid from pg_roles where rolname = $1)`,
          [ROLE],
        ),
      ).toEqual([]);
    });

    it('has SELECT only on realtime.messages and no column or sequence grants in application or storage schemas', async () => {
      const rows = await db.admin.execute<{ name: string; privilege: string }>(
        `
      select c.oid::regclass::text as name, p.privilege
        from pg_class c join pg_namespace n on n.oid = c.relnamespace,
             unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(privilege)
       where n.nspname = any($2::text[]) and c.relkind in ('r','p','v','m','f')
         and has_table_privilege($1, c.oid, p.privilege) order by 1,2`,
        [ROLE, schemas],
      );
      expect(rows).toEqual([{ name: 'realtime.messages', privilege: 'SELECT' }]);
      expect(
        await db.admin.execute(
          `select c.oid::regclass::text as name
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=any($2::text[]) and c.relkind='S'
      and has_sequence_privilege($1,c.oid,'USAGE,SELECT,UPDATE')`,
          [ROLE, schemas],
        ),
      ).toEqual([]);
      expect(
        await db.admin.execute(
          `select c.oid::regclass::text as name, a.attname
      from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid
      where n.nspname in ('public','storage') and c.relkind in ('r','p','v','m','f')
      and a.attnum>0 and not a.attisdropped
      and has_column_privilege($1,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')`,
          [ROLE],
        ),
      ).toEqual([]);
    });

    it('executes only the two receive helpers, including privileges inherited from PUBLIC', async () => {
      const rows = await db.admin.execute<{ name: string }>(
        `select p.oid::regprocedure::text as name
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname=any($2::text[]) and has_function_privilege($1,p.oid,'EXECUTE') order by 1`,
        [ROLE, schemas],
      );
      expect(rows.map((row) => row.name)).toEqual([
        'ops_live_may_receive(text)',
        'realtime.topic()',
      ]);
      const policies = await db.admin.execute(`select roles::text[] as roles,cmd from pg_policies
      where schemaname='realtime' and tablename='messages' and policyname='ops_live_receive'`);
      expect(policies).toEqual([{ roles: [ROLE], cmd: 'SELECT' }]);
      const [old] = await db.admin.execute<{ may: boolean }>(`select
      has_function_privilege('authenticated','public.ops_live_may_receive(text)','EXECUTE') as may`);
      expect(old?.may).toBe(false);
    });

    it('cannot be reached by Data API or Storage roles, directly or through membership chains', async () => {
      expect(
        await db.admin.execute(
          `select rolname from pg_roles
      where rolname in ('authenticator','supabase_storage_admin','anon','authenticated','service_role')
        and pg_has_role(oid,$1,'MEMBER')`,
          [ROLE],
        ),
      ).toEqual([]);
      expect(
        await db.admin.execute(
          `select nspname from pg_namespace
      where nspname=any($2::text[]) and has_schema_privilege($1,oid,'CREATE')`,
          [ROLE, schemas],
        ),
      ).toEqual([]);
    });
  },
);
