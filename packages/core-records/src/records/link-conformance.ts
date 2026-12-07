// SPDX-License-Identifier: AGPL-3.0-only
//
// The domain-model conformance rules for link attributes and retired
// identifiers (#2644, migration 20261208090000_contact_links). Each rule is the
// schema's, so every entry point keeps it; this reads the catalogue of the
// migrated database to show the schema still says so, the way the slot rules
// beside it do. A rule here that the catalogue stops carrying is a finding,
// not a quiet change in what a contact means.

import type { AdminConnection } from '../tenancy/database.ts';
import type { Finding } from '../tenancy/conformance.ts';

type Read = AdminConnection['execute'];

interface CheckRule {
  readonly table: string;
  readonly constraint: string;
  readonly rule: string;
}

const CHECKS: readonly CheckRule[] = [
  {
    table: 'record_links',
    constraint: 'record_links_main_is_live',
    rule: 'an ended link is never the main contact',
  },
  {
    table: 'record_links',
    constraint: 'record_links_end_is_whole',
    rule: 'an ended link names who ended it',
  },
  {
    table: 'record_links',
    constraint: 'record_links_period_order',
    rule: 'a link never ends before it started',
  },
  {
    table: 'record_links',
    constraint: 'record_links_only_contact_ends',
    rule: 'only a contact link ends; every other link stays live',
  },
  {
    table: 'person_identifiers',
    constraint: 'person_identifiers_retirement_is_whole',
    rule: 'a retired identifier names who retired it',
  },
];

interface IndexRule {
  readonly index: string;
  /** The definition must hold these, as `pg_get_indexdef` prints them. */
  readonly holds: readonly string[];
  readonly rule: string;
}

const INDEXES: readonly IndexRule[] = [
  {
    index: 'record_links_one_main_idx',
    holds: ['UNIQUE', '(business_id, link_type, from_record_id)', 'WHERE is_main'],
    rule: 'a client has one live main contact at most',
  },
  {
    index: 'record_links_edge_idx',
    holds: [
      'UNIQUE',
      '(business_id, link_type, from_record_id, to_record_id)',
      'WHERE (ended_at IS NULL)',
    ],
    rule: 'an ended link frees its edge and only one live edge holds it',
  },
];

interface TriggerRule {
  readonly trigger: string;
  /** Arguments the trigger must pass, or none to need only that it fires. */
  readonly arguments: readonly string[];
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
  { trigger: 'record_links_immutable', arguments: LINK_IDENTITY, rule: "a link's ends never move" },
  { trigger: 'record_links_ended_is_final', arguments: [], rule: 'an ended link never changes' },
];

async function checkRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<{ readonly table: string; readonly conname: string }>(
    `select t.relname as table, c.conname from pg_constraint c
       join pg_class t on t.oid = c.conrelid
       join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public' and c.contype = 'c'
        and t.relname in ('record_links', 'person_identifiers')`,
  );
  const present = new Set(rows.map((row) => `${row.table}.${row.conname}`));
  return CHECKS.filter((each) => !present.has(`${each.table}.${each.constraint}`)).map((each) => ({
    rule: each.rule,
    object: `${each.table}.${each.constraint}`,
    detail: 'the constraint is absent, so the schema no longer refuses it',
  }));
}

async function indexRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<{ readonly indexname: string; readonly indexdef: string }>(
    `select indexname, indexdef from pg_indexes
      where schemaname = 'public' and tablename = 'record_links'`,
  );
  const byName = new Map(rows.map((row) => [row.indexname, row.indexdef]));
  const findings: Finding[] = [];
  for (const each of INDEXES) {
    const definition = byName.get(each.index);
    const missing =
      definition === undefined
        ? ['the index']
        : each.holds.filter((part) => !definition.includes(part));
    if (missing.length === 0) continue;
    findings.push({
      rule: each.rule,
      object: `record_links.${each.index}`,
      detail: `the index lacks ${missing.join(', ')}`,
    });
  }
  return findings;
}

async function triggerRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<{ readonly tgname: string; readonly args: string }>(
    `select g.tgname, encode(g.tgargs, 'escape') as args from pg_trigger g
       join pg_class t on t.oid = g.tgrelid
       join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public' and t.relname = 'record_links' and not g.tgisinternal
        and g.tgenabled <> 'D'`,
  );
  // `tgargs` holds each argument followed by a NUL, which `escape` prints as \000.
  const byName = new Map(
    rows.map((row) => [row.tgname, new Set(row.args.split('\\000').filter((arg) => arg !== ''))]),
  );
  const findings: Finding[] = [];
  for (const each of TRIGGERS) {
    const held = byName.get(each.trigger);
    const missing =
      held === undefined ? ['the trigger'] : each.arguments.filter((arg) => !held.has(arg));
    if (missing.length === 0) continue;
    findings.push({
      rule: each.rule,
      object: `record_links.${each.trigger}`,
      detail: `the trigger lacks ${missing.join(', ')}`,
    });
  }
  return findings;
}

/** The link and identifier rules of the domain model, read from the catalogue. */
export async function linkConformance(read: Read): Promise<readonly Finding[]> {
  return [...(await checkRules(read)), ...(await indexRules(read)), ...(await triggerRules(read))];
}
