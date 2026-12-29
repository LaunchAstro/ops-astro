// SPDX-License-Identifier: AGPL-3.0-only
//
// The SQL the made-up guard installs (made-up-only.ts says what it is for):
// the ledger, the guard trigger, the watch and protect(), and the two
// catalogue questions both files ask, which tables are guarded and whether a
// guard still stands.

export const GUARD: string = 'ops_astro_made_up_guard';
export const LEDGER: string = 'ops_astro_made_up.untrusted';
/**
 * The digests of the only sign-in addresses the guard admits: the list
 * `db:admit` installs, which every later install keeps. Empty: no list.
 */
export const ADMITTED: string = 'ops_astro_made_up.sign_ins';
/**
 * The id digest of each sign-in written at a listed address that `auth:seed`
 * has not vouched for as one it created (made-up-sign-ins.ts).
 */
export const UNVOUCHED: string = 'ops_astro_made_up.unvouched';
/**
 * Each admitted session's tag digest, by its backend, so a later run's
 * admission leaves an earlier one's tag good, and a tag ends with its session.
 */
const SEEDS = 'ops_astro_made_up.seeds';
/** This backend, by pid and start, so a reused pid is another backend. */
const THIS_BACKEND = `select pid, backend_start from pg_stat_activity where pid = pg_backend_pid()`;

/** Tenant tables and the sign-in table, from the catalogue: names, never rows. */
export const GUARDED: string = `select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind = 'r' and ((n.nspname = 'auth' and c.relname = 'users')
      or (n.nspname = 'public' and exists (select from pg_attribute a
            where a.attrelid = c.oid and a.attname = 'business_id' and not a.attisdropped)))`;

/**
 * auth.users's oid, or null, found in the catalogue by schema and name as
 * GUARDED finds it, so no check names the table itself.
 */
const SIGN_IN_TABLE = `(select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'auth' and c.relname = 'users')`;

/**
 * Whether guard trigger `t` stands: exactly the trigger protect() makes, an
 * immediate row trigger after insert or update calling guard(), with no
 * condition or column list, either enabled always with no argument, or, on
 * auth.users while this login does not own it, at origin with the argument
 * 'origin' (hex 6f726967696e00: the word and its closing NUL). Fields, not
 * printed text, so the session's search path cannot change the answer, and a
 * look-alike under the guard's name never stands. At origin a session in
 * replica mode skips the guard; only the table's owner could prevent that.
 * `login` is who keeps the guard, and `guard` its function's oid.
 */
const stands = (login: string, guard: string): string => `(t.tgfoid = ${guard}
    and t.tgtype = 21 and t.tgqual is null and t.tgattr = '' and t.tgconstraint = 0
    and ((t.tgenabled = 'A' and t.tgnargs = 0)
      or (t.tgenabled = 'O' and t.tgargs = decode('6f726967696e00', 'hex')
        and t.tgrelid = ${SIGN_IN_TABLE}
        and not pg_has_role(${login}, (select relowner from pg_class where oid = t.tgrelid),
          'USAGE'))))`;

/** Whether it stands for this login, which reaches the guard's schema. */
export const STANDS: string = stands(
  'current_user',
  `to_regprocedure('ops_astro_made_up.guard()')`,
);

/** One field of the guard's own function `name`, from the catalogue, which every role may read. */
const ownRoutine = (field: string, name: string): string =>
  `(select p.${field} from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'ops_astro_made_up' and p.proname = '${name}' and p.pronargs = 0)`;

/** Before the guard function: the schema, the ledger, the seed tags' digests, note() and pend(). */
const LEDGER_AND_NOTE = [
  `create schema if not exists ops_astro_made_up`,
  `revoke all on schema ops_astro_made_up from public`,
  `create table if not exists ${LEDGER} (relation text primary key)`,
  `create table if not exists ${SEEDS} (pid integer, started timestamptz, digest text not null,
    primary key (pid, started))`,
  `
  create or replace function ops_astro_made_up.note(relation text) returns void
    language sql security definer set search_path = pg_catalog, pg_temp
    as $$ insert into ${LEDGER} values (relation) on conflict do nothing $$`,
  `create table if not exists ${ADMITTED} (digest text primary key)`,
  `create table if not exists ${UNVOUCHED} (sign_in text primary key)`,
  `
  create or replace function ops_astro_made_up.pend(sign_in text) returns void
    language sql security definer set search_path = pg_catalog, pg_temp
    as $$ insert into ${UNVOUCHED} values (encode(sha256(convert_to(sign_in, 'UTF8')), 'hex'))
      on conflict do nothing $$`,
];

/** The list as an SQL array literal, each digest checked before it reaches SQL. */
function guardList(signIns: readonly string[]): string {
  if (signIns.some((digest) => !/^[0-9a-f]{64}$/u.test(digest)))
    throw new Error('made-up-install: a sign-in digest is not a sha256 hex digest');
  return `array[${signIns.map((digest) => `'${digest}'`).join(', ')}]::text[]`;
}

// A write is the seed's when it tags its transaction on the session the seed
// bound (`bindSeed`) and admitted, which installed that tag's digest for this
// backend; it is a person's on staging when the role it runs as, an owner's
// definer function included, is neither owner nor superuser. The guard runs as
// the writer, so current_user is that role, and only an owner or superuser
// reads the digests.
//
// A sign-in passes when its address is a made-up `.local` one and, while a
// sign-in list is installed (`db:admit`, kept by every later install), its
// address's digest is on the list. The list is part of the function's text,
// so the guard reads no table for it, whichever role writes the sign-in. A
// listed sign-in written, or moved to its address, is pended until `auth:seed`
// or the seed vouches for it as one it created: an owner's row at a seed
// address is not.
const GUARD_FUNCTION = `
    create or replace function ops_astro_made_up.guard() returns trigger
      language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
    begin
      if tg_table_schema = 'auth' then
        if new.email is null or lower(new.email) not like '%.local' /*listed*/ then
          perform ops_astro_made_up.note('auth.users'); /*pended*/
        end if;
      elsif (select rolsuper from pg_roles where rolname = current_user)
          or pg_has_role(current_user,
               (select datdba from pg_database where datname = current_database()), 'member')
      then
        if current_setting('ops_astro.writer', true) is distinct from
            current_setting('ops_astro.seeder', true)
          or not exists (select from ${SEEDS} where (pid, started) in (${THIS_BACKEND})
            and digest = encode(sha256(convert_to(
              coalesce(current_setting('ops_astro.seeder', true), ''), 'UTF8')), 'hex'))
        then
          perform ops_astro_made_up.note(tg_table_schema || '.' || tg_table_name);
        end if;
      end if;
      return null;
    end $$`;

/**
 * The guard function, made from the list as it stands once this install holds
 * the list's lock, after writing `signIns` there when given. Installs take the
 * lock one at a time, so none installs a list another has since replaced, and
 * none ever sees it half written.
 */
function installGuard(signIns: readonly string[] | undefined): string {
  const write =
    signIns === undefined
      ? ''
      : `delete from ${ADMITTED};
      ${signIns.length === 0 ? '' : `insert into ${ADMITTED} select distinct unnest(${guardList(signIns)});`}`;
  return `
    do $install$
    declare
      listed text;
    begin
      lock table ${ADMITTED} in share row exclusive mode;
      ${write}
      if exists (select from ${ADMITTED} where digest !~ '^[0-9a-f]{64}$') then
        raise exception 'made-up-install: a sign-in digest is not a sha256 hex digest';
      end if;
      select string_agg(quote_literal(digest), ', ' order by digest) into listed from ${ADMITTED};
      execute replace(replace($guard$${GUARD_FUNCTION}$guard$,
        '/*listed*/', case when listed is null then '' else
          $l$ or encode(sha256(convert_to(lower(new.email), 'UTF8')), 'hex')
            <> all (array[$l$ || listed || $l$]::text[])$l$ end),
        '/*pended*/', case when listed is null then '' else
          $p$
        elsif tg_op = 'INSERT' or old.email is distinct from new.email
          or old.id is distinct from new.id then
          perform ops_astro_made_up.pend(new.id::text);$p$ end);
    end $install$`;
}

/**
 * The watch, which runs as whoever changes a table and never with its owner's
 * rights: the API-role checks a migrate run ends with refuse an event trigger's
 * routine that has them, since Postgres asks no grant for one. It judges from
 * the catalogue alone. For the guard's keeper, the role that owns the watch, or
 * one that holds the keeper's rights, it guards a new table and notes a guard
 * switched off. Any other role cannot reach protect() or note(), so there it
 * refuses the statement, and nothing is left to guard or note. `keeper`, never
 * the caller, is who a guard has to stand for.
 */
export const WATCH: string = `
  create or replace function ops_astro_made_up.watch() returns event_trigger
    language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
  declare
    command record;
    keeper oid := ${ownRoutine('proowner', 'watch')};
    keeps boolean := pg_has_role(current_user, keeper, 'USAGE');
  begin
    for command in select * from pg_event_trigger_ddl_commands() loop
      if command.command_tag = 'CREATE TABLE' then
        if keeps then
          perform ops_astro_made_up.protect(command.objid);
        elsif command.objid in (${GUARDED}) then
          raise exception 'made-up guard: only its keeper may make a table it guards'
            using errcode = 'insufficient_privilege';
        end if;
      elsif command.command_tag = 'ALTER TABLE' and exists (select from pg_trigger t
          where t.tgrelid = command.objid and t.tgname = '${GUARD}'
            and not ${stands('keeper', ownRoutine('oid', 'guard'))}) then
        if not keeps then
          raise exception 'made-up guard: only its keeper may switch it off'
            using errcode = 'insufficient_privilege';
        end if;
        perform ops_astro_made_up.note('guard');
      end if;
    end loop;
  end $$`;

/** After the guard function: the watch, protect() and the event trigger. */
const WATCH_AND_PROTECT = [
  WATCH,
  // Guards one table if it is a tenant or sign-in table without one. A table
  // is empty when CREATE TABLE ends; CREATE TABLE AS is another tag, never
  // guarded here, so its rows are never vouched for. Only a table's owner may
  // enable a trigger always. On hosted Supabase auth.users belongs to
  // supabase_auth_admin, so when this login does not own it the guard is made
  // with the argument 'origin' and left at origin (see STANDS); any other
  // table this login does not own still fails, as it always has.
  `
  create or replace function ops_astro_made_up.protect(target oid) returns void
    language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
  declare
    always boolean := target is distinct from ${SIGN_IN_TABLE}
      or pg_has_role((select relowner from pg_class where oid = target), 'USAGE');
  begin
    if target in (${GUARDED}) and not exists (select from pg_trigger
        where tgrelid = target and tgname = '${GUARD}') then
      execute format('create trigger ${GUARD} after insert or update on %s
        for each row execute function ops_astro_made_up.guard(%s)', target::regclass,
        case when always then '' else '''origin''' end);
      if always then
        execute format('alter table %s enable always trigger ${GUARD}', target::regclass);
      end if;
    end if;
  end $$`,
  `revoke all on all functions in schema ops_astro_made_up from public`,
  `do $event$
  begin
    if exists (select from pg_event_trigger e where e.evtname = '${GUARD}'
        and (e.evtfoid = to_regprocedure('ops_astro_made_up.watch()')
          and e.evtevent = 'ddl_command_end'
          and e.evttags @> array['CREATE TABLE', 'ALTER TABLE']::text[]
          and e.evttags <@ array['CREATE TABLE', 'ALTER TABLE']::text[]) is not true) then
      raise exception 'made-up-install: the event trigger has a different binding';
    end if;
    if not exists (select from pg_event_trigger where evtname = '${GUARD}') then
      create event trigger ${GUARD} on ddl_command_end
        when tag in ('CREATE TABLE', 'ALTER TABLE') execute function ops_astro_made_up.watch();
    end if;
    alter event trigger ${GUARD} enable always;
  end $event$`,
];

/**
 * The guard and the watch, in order; each statement is safe to run again.
 * `seedDigest` is the digest of the seed's tag, the only form the guard holds,
 * kept for this backend beside other live seed sessions' digests; the digests
 * of sessions that have ended go. `signIns`, the digests of the only sign-in
 * addresses the guard admits from now on, replaces the list in ADMITTED;
 * without it the install keeps the list there, if any.
 */
export function installStatements(
  seedDigest: string,
  signIns?: readonly string[],
): readonly string[] {
  return [
    ...LEDGER_AND_NOTE,
    // A login sees every session's pid, though not always its start.
    `delete from ${SEEDS} where pid not in (select pid from pg_stat_activity)`,
    `insert into ${SEEDS} select pid, backend_start, '${seedDigest}' from (${THIS_BACKEND}) b
      on conflict do nothing`,
    installGuard(signIns),
    ...WATCH_AND_PROTECT,
  ];
}
