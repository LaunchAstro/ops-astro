// SPDX-License-Identifier: AGPL-3.0-only
//
// Staging holds made-up data only (ticket S0-1), so the seed refuses a database
// it cannot vouch for. It decides from metadata the seed itself installed, and
// never reads a business's, person's, record's or sign-in's row to decide:
//
// - The mark: a comment on the database, written by the seed.
// - The guard: a trigger on every tenant table (each public table with a
//   `business_id`) and on `auth.users`. A write by the database's owner or a
//   superuser that neither the seed nor the migrate run tagged, as a restore
//   or a hand-loaded file is, lands in the guard's ledger by table name, never
//   by content. The migrate run tags its own transactions the same way
//   (`vouchForMigrations`). So does a
//   sign-in whose address is not a made-up `.local` one, and, while `db:admit`'s
//   sign-in list stands, one whose address is not on it. Writes through the
//   application's own role are what people typed on staging, and pass. The
//   seed's tag is a secret its process makes at start and never stores: the
//   guard holds only its digest, kept for the session the seed bound by
//   parameter and admitted, and admits the tag only there, so no other
//   session, restore or file can make or replay a tag that passes. Another
//   run's admission leaves it good; it ends with that session.
// - The watch: an event trigger that guards a table from its creation and
//   notes a guard switched off (`pg_restore --disable-triggers` does that).
//   Guards and watch fire in every replication mode, but one: on hosted
//   Supabase only auth.users's owner may enable a trigger always, so its guard
//   stands at origin and a session in replica mode skips it (made-up-install.ts).
//
// A marked database is refused if its ledger names anything, or any tenant
// table lacks a standing guard. An unmarked one is refused unless a person
// confirms it (LOCAL_SEED_MADE_UP=confirm) and every tenant table has never
// held a row, judged by its storage size. The guard stops a mistake; the owner
// can remove it on purpose, as the owner can write the mark by hand.
import { createHash, randomBytes } from 'node:crypto';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { GUARD, GUARDED, installStatements, LEDGER, STANDS } from './made-up-install.ts';

/** The one call this needs from the owner connection. */
export interface OwnerQuery {
  execute<Row>(text: string, parameters?: readonly unknown[]): Promise<readonly Row[]>;
}

const MARK = 'ops-astro made-up data; businesses: ';
const PEOPLE = '; people: ';
const digest = (id: string): string => createHash('sha256').update(id).digest('hex');
/** This process's seed tag; the guard knows its digest and nothing else. */
const SEED_SECRET = randomBytes(32).toString('hex');
const joined = (list: readonly string[]): string =>
  list
    .map((id) => digest(id))
    .toSorted()
    .join(',');

/** No tenant or sign-in table has ever held a row, judged by its storage size. */
const NEVER_HELD_A_ROW = `coalesce((select bool_and(pg_relation_size(g.oid) = 0) from (${GUARDED}) g), true)`;

const SIGNS: Readonly<Record<string, string>> = {
  'public.businesses': 'it holds a business the seed did not make',
  'public.people': 'it holds a person the seed did not make',
  'auth.users': 'it holds a sign-in that is not a made-up address',
  guard: 'a made-up guard was switched off',
};
const RECORD = 'it holds a record the seed cannot vouch for';
const UNGUARDED = 'a table has no made-up guard';
const OWNER = '(select datdba from pg_database where datname = current_database())';
/**
 * The owner's option A (NATHAN-GUARD-A): the guard answers for the app and the
 * seed, not for a person with top-level access, so staging refuses to start
 * while an object that writes past the guard's judgement of the writer exists.
 */
const SPECIAL: Readonly<Record<string, string>> = {
  'a view over a private table runs as a role other than the app role': `exists (select
      from pg_rewrite w join pg_class v on v.oid = w.ev_class
      join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = w.oid
     where d.refobjid in (${GUARDED}) and v.relowner is distinct from
       (select oid from pg_roles where rolname = 'ops_astro_app'))`,
  // The owner's definer functions are the guard's to judge: their writes are noted. So are
  // hosted Supabase's own: superuser supabase_admin, exact name (supabase/postgres@9b0996e).
  // And #2717's two sign-in definers, by exact name and owner, while they stay SQL reads whose owner writes nothing.
  'a definer function runs as a role past row security': `exists (select from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner
     where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema')
       and not (n.nspname = 'ops_astro_made_up' and p.proname in ('note', 'protect', 'watch'))
       and r.oid <> ${OWNER} and not (r.rolname = 'supabase_admin' and r.rolsuper)
       and not (r.rolname = 'ops_astro_sign_in_owner' and not r.rolsuper
         and p.oid = any (array_remove(array[to_regprocedure('ops.sign_in_businesses(text,text)'),
               to_regprocedure('public.login_address_held_elsewhere(text)')]::oid[], null))
         and p.provolatile <> 'v' and p.prolang = (select oid from pg_language where lanname = 'sql')
         and not pg_has_role(r.oid, ${OWNER}, 'member') and not exists (select from (${GUARDED}) g
           where has_table_privilege(r.oid, g.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
              or has_any_column_privilege(r.oid, g.oid, 'INSERT,UPDATE')))
       and (r.rolbypassrls or r.rolsuper or pg_has_role(r.oid, ${OWNER}, 'member')))`,
  // The name is split in this text, so another preflight's last query is not a match.
  'the seed tag is readable in another session': `exists (select from pg_stat_activity
     where datname = current_database() and pid <> pg_backend_pid()
       and query ilike '%ops_astro' || '.writer%')`,
};

async function specialSigns(admin: OwnerQuery): Promise<string[]> {
  const signs: string[] = [];
  // oxlint-disable-next-line no-await-in-loop
  for (const [sign, text] of Object.entries(SPECIAL)) if (await yes(admin, text)) signs.push(sign);
  return signs;
}

async function yes(admin: OwnerQuery, text: string): Promise<boolean> {
  const [row] = await admin.execute<{ yes: boolean }>(`select (${text}) as yes`);
  return row?.yes === true;
}

async function marked(admin: OwnerQuery): Promise<boolean> {
  const [row] = await admin.execute<{ mark: string | null }>(
    `select shobj_description(oid, 'pg_database') as mark
       from pg_database where datname = current_database()`,
  );
  const mark = row?.mark;
  return typeof mark === 'string' && mark.startsWith(MARK) && mark.includes(PEOPLE);
}

/**
 * Why this database may not be seeded, or none. `confirmed` is a person's
 * LOCAL_SEED_MADE_UP=confirm; it opens only an unmarked database that has never
 * held a tenant row. The seed's keys and names are no longer matched against
 * rows, so the second and fourth arguments are accepted and not read.
 */
export async function productionSigns(
  admin: OwnerQuery,
  _seedKeys: readonly string[] = [],
  confirmed = false,
  _seedNames: readonly string[] = [],
): Promise<string[]> {
  if (await marked(admin)) return [...(await guardSigns(admin)), ...(await specialSigns(admin))];
  if (!confirmed) return ['it carries no made-up mark'];
  const signs = (await yes(admin, NEVER_HELD_A_ROW))
    ? []
    : ['it carries no made-up mark and is not a new database'];
  return [...signs, ...(await specialSigns(admin))];
}

/**
 * Production's preflight: the signs that the made-up seed, or its guard, ever
 * ran on this database. Production holds real sign-ins and businesses, so
 * `productionSigns` refuses it by design; this asks the opposite, from the
 * seed's own mark, guard schema and watch alone, and reads no row. It does not
 * read `ops.installation`, which stays made-up until every first-client gate
 * item is done (migration 0058).
 */
export async function madeUpSeedSigns(admin: OwnerQuery): Promise<string[]> {
  const signs: string[] = [];
  if (await marked(admin)) signs.push('it carries the made-up mark');
  if (await yes(admin, `to_regnamespace('ops_astro_made_up') is not null`))
    signs.push('the made-up guard is installed');
  if (await yes(admin, `exists (select from pg_event_trigger where evtname = '${GUARD}')`))
    signs.push("the made-up guard's watch is installed");
  return signs;
}

/** What a marked database's guard says about its sign-ins, which no reset empties. */
const SIGN_IN_SIGNS = new Set([SIGNS['auth.users'], SIGNS['guard'], UNGUARDED]);

/**
 * Whether the staging reset may empty this database: no tenant or sign-in
 * table has ever held a row, or it is marked and its guard vouches for every
 * sign-in. The reset keeps the provider's sign-ins, their guard and the ledger's
 * notes on them (`markEmptied`), so the guard judges every sign-in it carries
 * over or makes. Judged from the mark, the guard and storage sizes alone.
 */
export async function resettable(admin: OwnerQuery): Promise<boolean> {
  if (await marked(admin))
    return !(await guardSigns(admin)).some((sign) => SIGN_IN_SIGNS.has(sign));
  return yes(admin, NEVER_HELD_A_ROW);
}

/** A marked database: what its guard's ledger names, and any table left unguarded. */
async function guardSigns(admin: OwnerQuery): Promise<string[]> {
  const signs = new Set<string>();
  if (await yes(admin, `to_regclass('${LEDGER}') is not null`))
    for (const { relation } of await admin.execute<{ relation?: string }>(
      `select relation from ${LEDGER} order by relation`,
    ))
      signs.add(SIGNS[relation ?? ''] ?? RECORD);
  else signs.add(UNGUARDED);
  const covered = `not exists (select from (${GUARDED}) g where not exists (select from pg_trigger t
      where t.tgrelid = g.oid and t.tgname = '${GUARD}' and ${STANDS}))
    and exists (select from pg_event_trigger where evtname = '${GUARD}' and evtenabled = 'A')`;
  if (!(await yes(admin, covered))) signs.add(UNGUARDED);
  return [...signs];
}

/**
 * Install, or refresh, the guard and the watch. It never clears the ledger.
 * `signIns` are the only sign-in addresses the guard admits until the next
 * install without them.
 */
export async function guardMadeUp(
  admin: OwnerQuery,
  signIns: readonly string[] = [],
): Promise<void> {
  // The guard and the watch, in order, for this process's seed tag.
  const listed = signIns.map((address) => digest(address.toLowerCase()));
  const install = installStatements(digest(SEED_SECRET), listed);
  // In order: each statement builds on the one before.
  // oxlint-disable-next-line no-await-in-loop
  for (const statement of install) await admin.execute(statement);
  for (const { oid } of await admin.execute<{ oid: number }>(GUARDED))
    // One table's guard at a time: each is DDL on its own table.
    // oxlint-disable-next-line no-await-in-loop
    await admin.execute('select ops_astro_made_up.protect($1)', [oid]);
}

/**
 * After the staging reset empties the product's schemas: the ledger forgets the
 * emptied tables, keeps its notes on sign-ins and guards (no reset empties
 * those), then guard and mark. A new database had no guard on `auth.users`, so
 * it is judged again under the guard, as the seed's admission is: a sign-in
 * made since the reset's check stops the reset, and the next run refuses it.
 */
export async function markEmptied(admin: OwnerQuery): Promise<void> {
  if (await yes(admin, `to_regclass('${LEDGER}') is not null`))
    await admin.execute(`delete from ${LEDGER} where relation not in ('auth.users', 'guard')`);
  const wasMarked = await marked(admin);
  await guardMadeUp(admin);
  if (!wasMarked && !(await yes(admin, NEVER_HELD_A_ROW)))
    throw new Error('made-up-only: a sign-in was made before the guard stood');
  await markMadeUp(admin, []);
}

/** Guard the database, then mark it with the businesses and people the seed made. */
export async function markMadeUp(
  admin: OwnerQuery,
  businessIds: readonly string[],
  personIds: readonly string[] = [],
): Promise<void> {
  await guardMadeUp(admin);
  await writeMark(admin, businessIds, personIds);
}

async function writeMark(
  admin: OwnerQuery,
  businessIds: readonly string[],
  personIds: readonly string[],
): Promise<void> {
  const [row] = await admin.execute<{ statement: string }>(
    "select format('comment on database %I is %L', current_database(), $1::text) as statement",
    [`${MARK}${joined(businessIds)}${PEOPLE}${joined(personIds)}`],
  );
  if (row === undefined) throw new Error('made-up-only: no mark statement');
  await admin.execute(row.statement);
}

/**
 * The seed's admission: judge, guard, then judge again before the first write.
 * A row that lands between the first judgement and the guard is seen by the
 * second, since the seed has written nothing yet; one after it is noted.
 */
export async function admitMadeUp(
  admin: OwnerQuery,
  confirmed: boolean,
  signIns: readonly string[] = [],
): Promise<string[]> {
  const signs = await productionSigns(admin, [], confirmed);
  if (signs.length > 0) return signs;
  await guardMadeUp(admin, signIns);
  return productionSigns(admin, [], confirmed);
}

/**
 * The local slice's admission before its first sign-in (`db:admit`, between
 * `auth:up` and `auth:seed`): the seed's admission, with the guard admitting
 * only `signIns`, `auth:seed`'s own addresses, then the mark with nothing made
 * yet, as the staging reset marks an emptied database. Any other sign-in
 * written after it is noted, so `db:seed` finds a marked database and refuses
 * one holding a sign-in `auth:seed` did not write. `db:seed`'s admission judges
 * that, then installs the guard without the list. A marked database is judged
 * and keeps its mark.
 */
export async function admitBeforeSignIns(
  admin: OwnerQuery,
  confirmed: boolean,
  signIns: readonly string[],
): Promise<string[]> {
  if (signIns.length === 0) throw new Error('made-up-only: no sign-in to admit');
  const wasMarked = await marked(admin);
  const signs = await admitMadeUp(admin, confirmed, signIns);
  if (signs.length === 0 && !wasMarked) await writeMark(admin, [], []);
  return signs;
}

/**
 * A FROM item that tags the statement's transaction as the seed's, so the guard
 * lets the seed's own write through the owner connection pass.
 */
export const SEED_TAG: string = `(select set_config('ops_astro.writer', '${SEED_SECRET}', true)) as seed`;

/**
 * Bind the seed's own session (one backend, `max: 1`): the tag passes only
 * there. The secret goes as a parameter, which no other session can read in
 * pg_stat_activity, so a tag read from a statement's text replays nowhere.
 */
export async function bindSeed(admin: OwnerQuery): Promise<void> {
  await admin.execute(`select set_config('ops_astro.seeder', $1, false)`, [SEED_SECRET]);
}

/** The guard's table of admitted sessions' tag digests (made-up-install.ts). */
const SEEDS = 'ops_astro_made_up.seeds';

/**
 * The migrate run's admission, on a database the made-up guard stands on: a
 * reviewed migration's writes, a backfill of a tenant table included, are the
 * run's own and pass the guard, as the seed's do. The tag is a secret this
 * call makes and never stores; the guard holds only its digest, for this one
 * backend (`connectAsAdmin` opens one), so it ends with the session. It is set
 * only inside each of the run's transactions, so a write on the same session
 * outside one, or on any other session, is still noted. Where no guard was
 * ever installed, production among them, it writes nothing and returns the
 * connection as it came.
 */
export async function vouchForMigrations(admin: AdminConnection): Promise<AdminConnection> {
  if (!(await yes(admin, `to_regclass('${SEEDS}') is not null`))) return admin;
  const secret = randomBytes(32).toString('hex');
  await admin.execute(`delete from ${SEEDS} where pid not in (select pid from pg_stat_activity)`);
  await admin.execute(
    `insert into ${SEEDS} select pid, backend_start, $1 from pg_stat_activity
      where pid = pg_backend_pid() on conflict do nothing`,
    [digest(secret)],
  );
  await withTag(admin.execute, `select set_config('ops_astro.seeder', $1, false)`, secret);
  return {
    ...admin,
    transaction: async (run, options) =>
      await admin.transaction(async (execute) => {
        await withTag(execute, `select set_config('ops_astro.writer', $1, true)`, secret);
        return await run(execute);
      }, options),
  };
}

/**
 * One statement that sends the tag. The driver's error for it holds the
 * statement's parameters, the tag among them, so it is replaced by one that
 * names only the SQLSTATE, with no cause.
 */
async function withTag(
  execute: OwnerQuery['execute'],
  text: string,
  secret: string,
): Promise<void> {
  try {
    await execute(text, [secret]);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const state = typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code) ? code : 'unknown';
    // oxlint-disable-next-line preserve-caught-error -- its parameters hold the tag
    throw new Error(
      `made-up-only: the migrate run could not set its tag (SQLSTATE ${state}); nothing was applied`,
    );
  }
}
