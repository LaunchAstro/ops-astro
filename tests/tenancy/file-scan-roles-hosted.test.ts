// SPDX-License-Identifier: AGPL-3.0-only
//
// Who holds what on the file scan (#4004, 20261226030000), on a database shaped
// as a hosted project: `anon`, `authenticated` and `service_role` exist, with a
// hosted project's defaults, before any migration runs. The three roles hold
// exactly what is listed here, their functions answer their one caller, and the
// scanner's login reads no table.

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';
import { classify } from './restricted-calls-cases.ts';

const serverUrl = databaseUrlFromEnvironment();

const SCANNER_CALLS = {
  'ops.claim_file_scan(uuid)': 'select * from ops.claim_file_scan(null)',
  'ops.land_file_scan(uuid,uuid,uuid,text,text,bigint,text,text,text,timestamp with time zone)':
    'select ops.land_file_scan(null, null, null, null, null, null, null, null, null, null)',
  'ops.defer_file_scan(uuid,uuid,uuid,text)': 'select ops.defer_file_scan(null, null, null, null)',
  'ops.file_scanner_beat(text,timestamp with time zone,boolean)':
    'select ops.file_scanner_beat(null, null, null)',
} as const;
const OWNER_CALLS = {
  'ops.set_file_uploads(boolean,text,text)': 'select ops.set_file_uploads(null, null, null)',
  'ops.reopen_file_scan(uuid,uuid,text)': 'select ops.reopen_file_scan(null, null, null)',
} as const;
const TRIGGERS = ['client_reference_guard()', 'file_scan_made()', 'file_scan_found_changed()'];

const SCAN_COLUMNS = ['refusal', 'scan_engine', 'scanned_at', 'status'];
const RESET_COLUMNS =
  'absences attempts audited_at claim claimed_at engine found_changed_at landed_at next_at object_removed_at refusal seen_bytes seen_digest seen_tag signatures_at state waiting_since'.split(
    ' ',
  );
const on = (right: string, table: string, columns: readonly string[]): string[] =>
  columns.map((column) => `${right} ${table}.${column}`);
/** The catalogue leaves `public` out of a name, as it is on the search path. */
const named = (line: string): string =>
  / ops\./u.test(line) ? line : line.replace(' ', ' public.');

/** Everything each role holds on a table or a column, and nothing more. */
const HOLDS = {
  ops_astro_scan_path: [
    'INSERT public.file_scans',
    'SELECT public.client_references',
    'SELECT public.file_scans',
    'UPDATE ops.file_scanner',
    'UPDATE public.file_scans',
    ...on('SELECT', 'public.client_reference_copies', [
      'business_id',
      'client_id',
      'copied_at',
      'reference_id',
    ]),
    'UPDATE public.client_reference_copies.copied_at',
    ...on('UPDATE', 'public.client_references', [...SCAN_COLUMNS, 'updated_at']),
  ].toSorted(),
  ops_astro_reopen_path: [
    'INSERT ops.file_scan_reopenings',
    'SELECT public.file_scans',
    ...on('SELECT', 'public.client_references', ['business_id', 'id', ...SCAN_COLUMNS]),
    ...on('UPDATE', 'public.client_references', SCAN_COLUMNS),
    ...on('UPDATE', 'public.file_scans', RESET_COLUMNS),
  ].toSorted(),
  ops_astro_scanner: [],
} as const;

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('the roles of the file scan, hosted-shaped', () => {
  let db: EmptyDatabase;
  let scanner: string;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('fsh');
    scanner = `${db.name}_scan`;
    await db.admin.execute(
      `create role "${scanner}" login password '${randomBytes(24).toString('base64url')}'
         nosuperuser nocreatedb nocreaterole nobypassrls inherit in role ops_astro_scanner`,
    );
  }, 240_000);
  afterAll(async () => {
    await db?.admin.execute(`drop role if exists "${scanner}"`);
    await db?.drop();
  });

  const callAs = async (role: string, text: string): Promise<string> => {
    try {
      await db.admin.transaction(async (execute) => {
        await execute(`set local role "${role}"`);
        await execute(text);
      });
      return 'ran';
    } catch (error) {
      return classify(error).kind;
    }
  };

  it('holds each role to its table and column rights, and to no other role', async () => {
    const held = await db.admin.execute<{ role: string; line: string }>(
      `select a.grantee::regrole::text as role, a.privilege_type || ' ' || c.oid::regclass as line
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join lateral aclexplode(c.relacl) a
        where a.grantee in ('ops_astro_scan_path'::regrole, 'ops_astro_reopen_path'::regrole,
                            'ops_astro_scanner'::regrole) and c.relkind <> 'S'
       union all
       select a.grantee::regrole::text, a.privilege_type || ' ' || c.oid::regclass || '.' || t.attname
         from pg_attribute t join pg_class c on c.oid = t.attrelid
         cross join lateral aclexplode(t.attacl) a
        where a.grantee in ('ops_astro_scan_path'::regrole, 'ops_astro_reopen_path'::regrole,
                            'ops_astro_scanner'::regrole)`,
    );
    const of = (role: string): readonly string[] =>
      held
        .filter((row) => row.role === role)
        .map((row) => named(row.line))
        .toSorted();
    expect({
      ops_astro_scan_path: of('ops_astro_scan_path'),
      ops_astro_reopen_path: of('ops_astro_reopen_path'),
      ops_astro_scanner: of('ops_astro_scanner'),
    }).toEqual(HOLDS);
    const roles = await db.admin.execute<Record<string, unknown>>(
      `select r.rolname, r.rolcanlogin or r.rolsuper or r.rolcreatedb or r.rolcreaterole
              or r.rolreplication or r.rolbypassrls as powers,
              exists (select from pg_auth_members m where m.member = r.oid) as holds_a_role,
              exists (select from pg_auth_members m where m.roleid = r.oid
                       and (m.inherit_option or m.set_option)
                       and m.member <> $1::text::regrole) as is_held
         from pg_roles r where r.rolname = any($2) order by 1`,
      [`"${scanner}"`, Object.keys(HOLDS)],
    );
    expect(roles).toEqual(
      ['ops_astro_reopen_path', 'ops_astro_scan_path', 'ops_astro_scanner'].map((rolname) => ({
        rolname,
        powers: false,
        holds_a_role: false,
        // Another file's scanner login may stand on the same server.
        is_held: rolname === 'ops_astro_scanner' ? expect.any(Boolean) : false,
      })),
    );
  });

  it('pins every function: its owner, whose rights it takes, its search path and its callers', async () => {
    const rows = await db.admin.execute<Record<string, unknown>>(
      `select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner) as owner,
              p.prosecdef as definer, p.proconfig as config,
              (select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC'
                                              else a.grantee::regrole::text end order by 1), '{}')
                 from aclexplode(p.proacl) a where a.grantee <> p.proowner) as callers
         from pg_proc p where p.oid = any($1::text[]::regprocedure[]) order by 1`,
      [[...Object.keys(SCANNER_CALLS), ...Object.keys(OWNER_CALLS), ...TRIGGERS]],
    );
    const [me] = await db.admin.execute<{ name: string }>('select current_user::text as name');
    const config = ['search_path=pg_catalog, pg_temp'];
    const scan = { owner: 'ops_astro_scan_path', definer: true, config };
    const owned = { owner: me?.name, definer: false, config, callers: [] };
    expect(Object.fromEntries(rows.map(({ fn, ...row }) => [String(fn), row]))).toEqual({
      'client_reference_guard()': owned,
      'file_scan_found_changed()': owned,
      'file_scan_made()': { ...scan, callers: [] },
      ...Object.fromEntries(
        Object.keys(SCANNER_CALLS).map((fn) => [fn, { ...scan, callers: ['ops_astro_scanner'] }]),
      ),
      'ops.reopen_file_scan(uuid,uuid,text)': {
        owner: 'ops_astro_reopen_path',
        definer: true,
        config,
        callers: [me?.name],
      },
      'ops.set_file_uploads(boolean,text,text)': owned,
    });
  });

  it('answers the scanner its four functions and nobody else, and the owner alone the rest', async () => {
    const stranger = db.restrictedRole;
    const others = ['anon', 'authenticated', 'service_role', db.loginRole, 'ops_astro_mail'];
    const wrong: string[] = [];
    for (const [fn, text] of Object.entries({ ...SCANNER_CALLS, ...OWNER_CALLS })) {
      for (const role of [...others, stranger, 'ops_astro_worker', scanner]) {
        const may = role === scanner && fn in SCANNER_CALLS;
        // oxlint-disable-next-line no-await-in-loop -- one call after another
        const outcome = await callAs(role, text);
        if (outcome !== (may ? 'ran' : 'denied')) wrong.push(`${role} ${fn}: ${outcome}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("lets the scanner's login read no table and no column", async () => {
    const readable = await db.admin.execute(
      `select c.oid::regclass::text as name from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'ops') and c.relkind in ('r', 'v', 'm', 'p')
          and (has_table_privilege($1, c.oid, 'select, insert, update, delete, truncate')
               or has_any_column_privilege($1, c.oid, 'select, insert, update'))`,
      [scanner],
    );
    expect(readable).toEqual([]);
    for (const table of ['public.client_references', 'public.file_scans', 'ops.file_scanner'])
      // oxlint-disable-next-line no-await-in-loop -- one table after another
      expect(await callAs(scanner, `select 1 from ${table}`), table).toBe('denied');
  });

  it('lets the application write what it told of the scanner and nothing else of it', async () => {
    const rows = await db.admin.execute<{ line: string }>(
      `select r.name || ' ' || t.attname as line
         from (values ('insert'), ('update')) r (name) cross join pg_attribute t
        where t.attrelid = 'ops.file_scanner'::regclass and t.attnum > 0 and not t.attisdropped
          and has_column_privilege($1::name, t.attrelid, t.attname, r.name) order by 1`,
      [db.loginRole],
    );
    expect(rows.map((row) => row.line)).toEqual([
      'update signatures_told_at',
      'update silence_told_at',
    ]);
    expect(await callAs(db.loginRole, 'delete from ops.file_scanner')).toBe('denied');
  });

  it('gives the API roles nothing on the new tables', async () => {
    const wrong: string[] = [];
    for (const role of ['anon', 'authenticated', 'service_role'])
      for (const table of [
        'public.file_scans',
        'ops.file_scanner',
        'ops.file_uploads',
        'ops.file_scan_reopenings',
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one table after another
        const outcome = await callAs(role, `select 1 from ${table}`);
        if (outcome !== 'denied') wrong.push(`${role} ${table}: ${outcome}`);
      }
    expect(wrong).toEqual([]);
  });
});
