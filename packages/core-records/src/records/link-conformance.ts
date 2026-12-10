// SPDX-License-Identifier: AGPL-3.0-only
//
// The domain-model conformance rules for link attributes and retired
// identifiers (#2644, migration 20261208090000_contact_links). Each rule is the
// schema's, so every entry point keeps it; this reads the catalogue of the
// migrated database to show the schema still says so, the way the slot rules
// beside it do. A rule here that the catalogue stops carrying is a finding,
// not a quiet change in what a contact means.
//
// A name proves nothing on its own: a check of the same name can say `true`,
// an index of the same name can cover fewer rows, a trigger of the same name
// can fire only for replication, only on one column, after the write, under a
// condition, or call a function that no longer refuses. So each rule is read
// whole: the check and index exactly as Postgres prints them, and the trigger
// by when it fires, for which rows and columns, the function it calls, that
// function's body, and that it runs as its caller with exactly its pinned settings.

import type { AdminConnection } from '../tenancy/database.ts';
import type { Finding } from '../tenancy/conformance.ts';

type Read = AdminConnection['execute'];

interface CheckRule {
  readonly table: string;
  readonly constraint: string;
  /** The definition as `pg_get_constraintdef` prints it. */
  readonly definition: string;
  readonly rule: string;
}

const CHECKS: readonly CheckRule[] = [
  {
    table: 'record_links',
    constraint: 'record_links_main_is_live',
    definition: 'CHECK ((NOT (is_main AND (ended_at IS NOT NULL))))',
    rule: 'an ended link is never the main contact',
  },
  {
    table: 'record_links',
    constraint: 'record_links_end_is_whole',
    definition: 'CHECK (((ended_at IS NULL) = (ended_by_actor_id IS NULL)))',
    rule: 'an ended link names who ended it',
  },
  {
    table: 'record_links',
    constraint: 'record_links_period_order',
    definition: 'CHECK (((ended_at IS NULL) OR (ended_at >= started_at)))',
    rule: 'a link never ends before it started',
  },
  {
    table: 'record_links',
    constraint: 'record_links_only_contact_ends',
    definition: "CHECK (((ended_at IS NULL) OR (link_type = 'contact'::text)))",
    rule: 'only a contact link ends; every other link stays live',
  },
  {
    table: 'person_identifiers',
    constraint: 'person_identifiers_retirement_is_whole',
    definition: 'CHECK (((retired_at IS NULL) = (retired_by_actor_id IS NULL)))',
    rule: 'a retired identifier names who retired it',
  },
];

interface IndexRule {
  readonly index: string;
  /** The definition as `pg_indexes.indexdef` prints it. */
  readonly definition: string;
  readonly rule: string;
}

const INDEXES: readonly IndexRule[] = [
  {
    index: 'record_links_one_main_idx',
    definition:
      'CREATE UNIQUE INDEX record_links_one_main_idx ON public.record_links USING btree (business_id, link_type, from_record_id) WHERE is_main',
    rule: 'a client has one live main contact at most',
  },
  {
    index: 'record_links_edge_idx',
    definition:
      'CREATE UNIQUE INDEX record_links_edge_idx ON public.record_links USING btree (business_id, link_type, from_record_id, to_record_id) WHERE (ended_at IS NULL)',
    rule: 'an ended link frees its edge and only one live edge holds it',
  },
];

interface TriggerRule {
  readonly trigger: string;
  readonly fn: string;
  /** The arguments the trigger passes, in order. */
  readonly arguments: readonly string[];
  /** md5 of the function's body as the migrations leave it. */
  readonly body: string;
  readonly config: readonly string[] | null;
  readonly rule: string;
}

const LINK_IDENTITY = [
  'id',
  'business_id',
  'link_type',
  'from_record_id',
  'to_record_id',
  'created_at',
  'started_at',
];

const TRIGGERS: readonly TriggerRule[] = [
  {
    trigger: 'record_links_immutable',
    fn: 'public.refuse_immutable_columns',
    arguments: LINK_IDENTITY,
    body: '27621626917eed3ee7b6f3b61559377d',
    config: ['search_path=pg_catalog, public'],
    rule: "a link's ends never move",
  },
  {
    trigger: 'record_links_ended_is_final',
    fn: 'public.record_links_ended_is_final',
    arguments: [],
    body: '613db3d6871acd10d1ad43c82a7a5fb0',
    config: null,
    rule: 'an ended link never changes',
  },
];

/** `tgtype` for BEFORE UPDATE FOR EACH ROW: row (1) + before (2) + update (16). */
const BEFORE_UPDATE_EACH_ROW = 19;

async function checkRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<{ readonly name: string; readonly definition: string }>(
    `select t.relname || '.' || c.conname as name, pg_get_constraintdef(c.oid) as definition
       from pg_constraint c
       join pg_class t on t.oid = c.conrelid
       join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public' and c.contype = 'c' and c.convalidated
        and t.relname in ('record_links', 'person_identifiers')`,
  );
  const byName = new Map(rows.map((row) => [row.name, row.definition]));
  return CHECKS.filter(
    (each) => byName.get(`${each.table}.${each.constraint}`) !== each.definition,
  ).map((each) => ({
    rule: each.rule,
    object: `${each.table}.${each.constraint}`,
    detail: `the schema no longer holds ${each.definition} as a validated check`,
  }));
}

async function indexRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<{ readonly indexname: string; readonly indexdef: string }>(
    `select x.indexname, x.indexdef from pg_indexes x
       join pg_class c on c.relname = x.indexname
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = x.schemaname
       join pg_index i on i.indexrelid = c.oid
      where x.schemaname = 'public' and x.tablename = 'record_links'
        and i.indisvalid and i.indisready`,
  );
  const byName = new Map(rows.map((row) => [row.indexname, row.indexdef]));
  return INDEXES.filter((each) => byName.get(each.index) !== each.definition).map((each) => ({
    rule: each.rule,
    object: `record_links.${each.index}`,
    detail: `the schema no longer holds a valid ${each.definition}`,
  }));
}

interface TriggerRow {
  readonly tgname: string;
  readonly fn: string;
  readonly args: string;
  readonly body: string;
  readonly config: readonly string[] | null;
}

async function triggerRows(read: Read): Promise<ReadonlyMap<string, TriggerRow>> {
  // Only a trigger that fires for every application write counts: enabled for
  // origin sessions ('O') or always ('A'), before each row's update, on every
  // column, with no condition, calling a function that runs as its caller.
  const rows = await read<TriggerRow>(
    `select g.tgname, n2.nspname || '.' || p.proname as fn,
            encode(g.tgargs, 'hex') as args, md5(p.prosrc) as body, p.proconfig as config
       from pg_trigger g
       join pg_class t on t.oid = g.tgrelid
       join pg_namespace n on n.oid = t.relnamespace
       join pg_proc p on p.oid = g.tgfoid
       join pg_namespace n2 on n2.oid = p.pronamespace
      where n.nspname = 'public' and t.relname = 'record_links' and not g.tgisinternal
        and g.tgenabled in ('O', 'A') and g.tgtype = ${String(BEFORE_UPDATE_EACH_ROW)}
        and cardinality(g.tgattr::int2[]) = 0 and g.tgqual is null
        and not p.prosecdef`,
  );
  return new Map(rows.map((row) => [row.tgname, row]));
}

/**
 * `tgargs` as Postgres stores it: each argument followed by a NUL. Compared as
 * bytes, so one argument holding the names joined by commas, an extra
 * argument or a different order never reads as the named list.
 */
const storedArguments = (args: readonly string[]): string =>
  Buffer.from(args.map((arg) => `${arg}\0`).join(''), 'utf8').toString('hex');

function triggerHolds(each: TriggerRule, row: TriggerRow | undefined): boolean {
  if (row === undefined || row.fn !== each.fn) return false;
  if (row.body !== each.body) return false;
  if (JSON.stringify(row.config) !== JSON.stringify(each.config)) return false;
  return row.args === storedArguments(each.arguments);
}

async function triggerRules(read: Read): Promise<readonly Finding[]> {
  const byName = await triggerRows(read);
  return TRIGGERS.filter((each) => !triggerHolds(each, byName.get(each.trigger))).map((each) => ({
    rule: each.rule,
    object: `record_links.${each.trigger}`,
    detail: `the schema no longer runs ${each.fn}(${each.arguments.join(', ')}) before every update of each row`,
  }));
}

/** The link and identifier rules of the domain model, read from the catalogue. */
export async function linkConformance(read: Read): Promise<readonly Finding[]> {
  return [...(await checkRules(read)), ...(await indexRules(read)), ...(await triggerRules(read))];
}
