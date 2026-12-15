// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';

const ROLE = 'ops_astro_live_receiver';
const schemas = ['public', 'storage', 'ops', 'realtime'];
const migration = readFileSync('migrations/20261214225702_live_receiver_role.sql', 'utf8');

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

    provesRoleShape(() => db);
    provesTablePrivileges(() => db);
    provesFunctionPrivileges(() => db);
    provesRoleSeparation(() => db);
    provesInstallation(() => db);
    refusesUnexpectedRole(() => db);
    refusesUnexpectedPrivileges(() => db);
    provesApiRoleSwitchRefused(() => db);
    keepsEmittersBroadcasting(() => db);
  },
);

const SEND = 'realtime.send(jsonb,text,text,boolean)';
const EMITTERS = ['public.ops_live_emit(text,text)', 'public.ops_carry_ring(uuid,uuid,uuid,uuid)'];

// The emitters run as their owner. Hosted, that owner need not own
// realtime.send and may hold EXECUTE only through PUBLIC, which this migration
// revokes; a task save would then fail in ops_live_emit.
function keepsEmittersBroadcasting(getDb: () => RealtimeDatabase): void {
  // The database already holds this migration, so PUBLIC's EXECUTE is put back
  // to stand for a hosted project before it runs.
  const ownedByPlainRole = `create role live_emitter_owner nologin;
    grant usage on schema public, realtime to live_emitter_owner;
    grant execute on function ${SEND} to public;
    ${EMITTERS.map((fn) => `alter function ${fn} owner to live_emitter_owner;`).join('\n')}`;

  it('keeps realtime.send EXECUTE for an emitter owner that held it through PUBLIC', async () => {
    await expect(
      getDb().admin.transaction(async (execute) => {
        await execute(ownedByPlainRole);
        await execute(migration);
        const rows = await execute<{ allowed: boolean }>(
          `select has_function_privilege('live_emitter_owner', $1, 'EXECUTE') as allowed`,
          [SEND],
        );
        expect(rows).toEqual([{ allowed: true }]);
        await execute(`select public.ops_live_emit('live:probe', 'changed')`);
        throw new Error('proof completed; roll back');
      }),
    ).rejects.toThrow('proof completed; roll back');
  });

  it('refuses to install when an emitter owner cannot broadcast', async () => {
    await expect(
      getDb().admin.transaction(async (execute) => {
        await execute(ownedByPlainRole);
        await execute(`revoke execute on function ${SEND} from public`);
        await execute(migration);
      }),
    ).rejects.toThrow('cannot broadcast');
  });
}

function provesRoleShape(getDb: () => RealtimeDatabase): void {
  it('is a non-login role without administrative attributes or memberships', async () => {
    const db = getDb();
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
}

function provesTablePrivileges(getDb: () => RealtimeDatabase): void {
  it('has SELECT only on realtime.messages and no column or sequence grants in application or storage schemas', async () => {
    const db = getDb();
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
      and case when c.relkind='S' then has_sequence_privilege($1,c.oid,'USAGE,SELECT,UPDATE') else false end`,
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
}

function provesFunctionPrivileges(getDb: () => RealtimeDatabase): void {
  it('executes only the two receive helpers, including privileges inherited from PUBLIC', async () => {
    const db = getDb();
    const rows = await db.admin.execute<{ name: string }>(
      `select p.oid::regprocedure::text as name
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname=any($2::text[]) and has_function_privilege($1,p.oid,'EXECUTE') order by 1`,
      [ROLE, schemas],
    );
    expect(rows.map((row) => row.name)).toEqual(['ops_live_may_receive(text)', 'realtime.topic()']);
    const policies = await db.admin.execute(`select roles::text[] as roles,cmd from pg_policies
      where schemaname='realtime' and tablename='messages' and policyname='ops_live_receive'`);
    expect(policies).toEqual([{ roles: [ROLE], cmd: 'SELECT' }]);
    const [old] = await db.admin.execute<{ may: boolean }>(`select
      has_function_privilege('authenticated','public.ops_live_may_receive(text)','EXECUTE') as may`);
    expect(old?.may).toBe(false);
  });
}

function provesRoleSeparation(getDb: () => RealtimeDatabase): void {
  it('cannot be reached by Data API or Storage roles, directly or through membership chains', async () => {
    const db = getDb();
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
}

function provesApiRoleSwitchRefused(getDb: () => RealtimeDatabase): void {
  it.each(['authenticator', 'supabase_storage_admin'])(
    '%s cannot switch to the receiver even with its role present',
    async (role) => {
      await expect(
        getDb().admin.transaction(async (execute) => {
          await execute(`do $$ begin
          if not exists (select 1 from pg_roles where rolname = '${role}') then
            create role ${role} nologin nosuperuser noinherit;
          end if;
        end $$`);
          await execute(`set local session authorization ${role}`);
          await execute('set local role ops_astro_live_receiver');
        }),
      ).rejects.toMatchObject({ code: '42501' });
    },
  );
}

function provesInstallation(getDb: () => RealtimeDatabase): void {
  it('grants installed Realtime identities explicit SET-only membership', async () => {
    await expect(
      getDb().admin.transaction(async (execute) => {
        await execute(
          'create role supabase_realtime_admin nologin; create role supabase_admin nologin',
        );
        await execute(migration);
        const rows = await execute(`select r.rolname, m.inherit_option, m.set_option, m.admin_option
        from pg_auth_members m join pg_roles r on r.oid=m.member
        where m.roleid='ops_astro_live_receiver'::regrole order by 1`);
        expect(rows).toEqual(
          ['supabase_admin', 'supabase_realtime_admin'].map((rolname) => ({
            rolname,
            inherit_option: false,
            set_option: true,
            admin_option: false,
          })),
        );
        await execute('set local session authorization supabase_realtime_admin');
        await execute('set local role ops_astro_live_receiver');
        expect(await execute('select current_user as role')).toEqual([{ role: ROLE }]);
        expect(await execute('select count(*)::int as n from realtime.messages')).toEqual([
          { n: 0 },
        ]);
        throw new Error('proof completed; roll back');
      }),
    ).rejects.toThrow('proof completed; roll back');
  });
}

function refusesUnexpectedRole(getDb: () => RealtimeDatabase): void {
  it.each(['login', 'inherit', 'superuser', 'bypassrls', 'createdb', 'createrole', 'replication'])(
    'refuses an existing receive role with %s',
    async (attribute) => {
      await expect(
        getDb().admin.transaction(async (execute) => {
          await execute(`alter role ops_astro_live_receiver ${attribute}`);
          await execute(migration);
        }),
      ).rejects.toThrow('unexpected role shape');
    },
  );

  it('refuses an existing receiver with application table access', async () => {
    await expect(
      getDb().admin.transaction(async (execute) => {
        await execute('grant select on public.records to ops_astro_live_receiver');
        await execute(migration);
      }),
    ).rejects.toThrow('application or storage privileges');
  });
}

const unexpectedPrivileges = [
  [
    'another Realtime table SELECT',
    'create table realtime.receiver_probe (payload text); grant select on realtime.receiver_probe to ops_astro_live_receiver',
  ],
  [
    'PUBLIC Realtime table SELECT',
    'create table realtime.receiver_probe (payload text); grant select on realtime.receiver_probe to public',
  ],
  [
    'Realtime table maintenance',
    'create table realtime.receiver_probe (payload text); grant maintain on realtime.receiver_probe to ops_astro_live_receiver',
  ],
  [
    'message column INSERT',
    'grant insert (payload) on realtime.messages to ops_astro_live_receiver',
  ],
  ['PUBLIC message column INSERT', 'grant insert (payload) on realtime.messages to public'],
  [
    'another routine EXECUTE',
    'create function realtime.receiver_probe() returns int language sql as $f$ select 1 $f$; revoke all on function realtime.receiver_probe() from public; grant execute on function realtime.receiver_probe() to ops_astro_live_receiver',
  ],
  [
    'PUBLIC routine EXECUTE',
    'create function realtime.receiver_probe() returns int language sql as $f$ select 1 $f$; revoke all on function realtime.receiver_probe() from ops_astro_live_receiver',
  ],
  [
    'routine ownership after its own EXECUTE is revoked',
    'create function realtime.receiver_probe() returns int language sql as $f$ select 1 $f$; revoke all on function realtime.receiver_probe() from public; alter function realtime.receiver_probe() owner to ops_astro_live_receiver; revoke all on function realtime.receiver_probe() from ops_astro_live_receiver',
  ],
  ['unneeded schema USAGE', 'grant usage on schema ops to ops_astro_live_receiver'],
  [
    'a public routine without Realtime installed',
    'drop schema realtime cascade; create function public.receiver_probe() returns int language sql as $f$ select 1 $f$',
  ],
] as const;

function refusesUnexpectedPrivileges(getDb: () => RealtimeDatabase): void {
  it.each(unexpectedPrivileges)('refuses %s', async (_name, planted) => {
    await expect(
      getDb().admin.transaction(async (execute) => {
        await execute(planted);
        await execute(migration);
        throw new Error('unexpected privilege was accepted; roll back');
      }),
    ).rejects.toThrow('outside its receive-only profile');
  });
}
