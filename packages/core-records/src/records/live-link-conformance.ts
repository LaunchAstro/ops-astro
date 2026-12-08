// SPDX-License-Identifier: AGPL-3.0-only
//
// The domain-model conformance rules for reading record links (#2708,
// migration 20261209013000_live_record_links). An ended contact link is
// history, and the database keeps it out of every read the application makes:
// the application role holds nothing on `record_links`, reads and writes
// links through `live_record_links`, which holds only links that have not
// ended, and sees an ended link only through `contact_link_history`, which
// answers the caller's business alone. This reads the catalogue of the
// migrated database to show the schema still says so.
//
// Each rule is read whole, never by name: the privilege by asking Postgres
// what the role may do, through any grant or membership; the view by its
// definition as Postgres prints it, its owner and its options; the function by
// its body, its owner, that it runs as its owner and the settings it carries.
// `delete_record_links` is held the same way: it deletes ended links too, so
// it must answer the caller's business alone.

import type { AdminConnection } from '../tenancy/database.ts';
import type { Finding } from '../tenancy/conformance.ts';

type Read = AdminConnection['execute'];

const APP = 'ops_astro_app';
const OWNER = 'ops_astro_link_path';

/**
 * md5 of `live_record_links` as `pg_get_viewdef` prints it: every column of
 * `record_links` in table order, over that table aliased `l`, where
 * `ended_at is null`. Kept as a digest, like the function bodies, so no product
 * file names the table itself.
 */
const VIEW_DEFINITION = '42cd4f548223765852741d45af600e8a';

interface FunctionRule {
  readonly name: string;
  readonly arguments: string;
  /** md5 of the function's body as the migration leaves it. */
  readonly body: string;
  readonly rule: string;
}

const FUNCTIONS: readonly FunctionRule[] = [
  {
    name: 'contact_link_history',
    arguments: 'client_id uuid, person_id uuid',
    body: 'ab6c484e6ec429262487043be2b63bb7',
    rule: "an ended link is seen only through contact_link_history, in the caller's business",
  },
  {
    name: 'delete_record_links',
    arguments: 'record_ids uuid[]',
    body: '811dfd5f491bc803ee08c4b2f230429f',
    rule: "a record's links, ended ones included, are deleted in the caller's business alone",
  },
  {
    name: 'end_contact_link',
    arguments: 'link_id uuid, actor_id uuid',
    body: 'cf804a9cabc2bfe6275c745170423d3a',
    rule: "a contact link is ended only through end_contact_link, in the caller's business",
  },
  {
    name: 'contact_link_lock',
    arguments: 'client_id uuid, person_id uuid',
    body: '453c3e23acd991395a4d195a92773c6e',
    rule: "a live contact link is locked only through contact_link_lock, in the caller's business",
  },
  {
    name: 'contact_link_set_main',
    arguments: 'client_id uuid, link_id uuid',
    body: 'c9ce82a05cdde3354b3d2650b575a715',
    rule: "a client's main contact is moved only through contact_link_set_main, in the caller's business",
  },
  {
    name: 'contact_link_set_role',
    arguments: 'link_id uuid, new_role text',
    body: 'dbe80ba20b9db36a5330e67f534de4a5',
    rule: "a contact link's role is set only through contact_link_set_role, in the caller's business",
  },
];

async function appRule(read: Read): Promise<readonly Finding[]> {
  const [row] = await read<{ readonly reaches: boolean }>(
    `select has_table_privilege($1, 'public.record_links',
              'select, insert, update, delete, truncate, references, trigger')
         or has_any_column_privilege($1, 'public.record_links', 'select, insert, update, references')
         as reaches`,
    [APP],
  );
  if (row?.reaches !== true) return [];
  return [
    {
      rule: 'the application reads and writes links only through live_record_links',
      object: `record_links.${APP}`,
      detail: `${APP} holds a privilege on public.record_links itself`,
    },
  ];
}

async function viewRule(read: Read): Promise<readonly Finding[]> {
  const [row] = await read<{
    readonly definition: string;
    readonly owner: string;
    readonly options: readonly string[] | null;
  }>(
    `select md5(pg_get_viewdef(c.oid)) as definition, pg_get_userbyid(c.relowner) as owner,
            c.reloptions as options
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = 'live_record_links' and c.relkind = 'v'`,
  );
  const options = [...(row?.options ?? [])].toSorted();
  if (
    row?.definition === VIEW_DEFINITION &&
    row.owner === OWNER &&
    options.join(',') === 'check_option=local,security_barrier=true,security_invoker=false'
  ) {
    return [];
  }
  return [
    {
      rule: 'live_record_links holds only links that have not ended, read as its owner',
      object: 'live_record_links',
      detail: `the schema no longer holds the view over record_links where ended_at is null, owned by ${OWNER}, a locally checked security barrier that runs as its owner`,
    },
  ];
}

interface FunctionRow {
  readonly name: string;
  readonly body: string;
  readonly owner: string;
  readonly definer: boolean;
  readonly config: readonly string[] | null;
}

function functionHolds(each: FunctionRule, row: FunctionRow | undefined): boolean {
  return (
    row?.body === each.body &&
    row.owner === OWNER &&
    row.definer &&
    (row.config ?? []).join(',') === 'search_path=pg_catalog, pg_temp'
  );
}

async function functionRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<FunctionRow>(
    `select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
            md5(p.prosrc) as body, pg_get_userbyid(p.proowner) as owner,
            p.prosecdef as definer, p.proconfig as config
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = any ($1::text[])`,
    [FUNCTIONS.map((each) => each.name)],
  );
  const byName = new Map(rows.map((row) => [row.name, row]));
  return FUNCTIONS.filter(
    (each) => !functionHolds(each, byName.get(`${each.name}(${each.arguments})`)),
  ).map((each) => ({
    rule: each.rule,
    object: each.name,
    detail: `the schema no longer holds ${each.name}(${each.arguments}) as the migration wrote it, run as ${OWNER}`,
  }));
}

/** No role may act as the owner or inherit its rights; a migrator may only administer it. */
async function membersRule(read: Read): Promise<readonly Finding[]> {
  const [row] = await read<{ readonly held: boolean }>(
    `select exists (select from pg_auth_members m
                     where m.roleid = to_regrole($1) and (m.inherit_option or m.set_option)) as held`,
    [OWNER],
  );
  if (row?.held !== true) return [];
  return [
    {
      rule: `no role reads record_links through ${OWNER}`,
      object: `${OWNER}.members`,
      detail: `a role can act as ${OWNER} or inherit its rights on record_links`,
    },
  ];
}

/** The rules that keep an ended link out of the application's reads, read from the catalogue. */
export async function liveLinkConformance(read: Read): Promise<readonly Finding[]> {
  return [
    ...(await appRule(read)),
    ...(await membersRule(read)),
    ...(await viewRule(read)),
    ...(await functionRules(read)),
  ];
}
