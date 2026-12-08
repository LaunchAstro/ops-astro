// SPDX-License-Identifier: AGPL-3.0-only
//
// Once a command can end a link (a contact removed from a client), every read
// of record_links must leave ended links out. A read does that in one of two
// ways: it filters on `ended_at is null`, or it reads only link types the
// schema never lets end; either way with no `or` that could let one back in.
// A read that wants history (an ended link brought back) says so in its own
// text: `-- reads ended links on purpose: <why>`. The schema's check `record_links_only_contact_ends` lets only a
// contact link end, so a read of `blocks` or `duplicated_from` links (the task
// reads, the map frontier and its stored functions) never meets an ended one.
// This reads every query in the product source and the migrations and names
// any read of record_links that does neither.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** The link type the schema lets end; every other type stays live. */
const ENDING_TYPE = 'contact';

const READ = /\b(?:from|join)\s+(?:public\.)?record_links\b/giu;
const DELETE_BEFORE = /\bdelete\s+$/iu;
const TYPE_LITERAL = /\blink_type\s*=\s*'([a-z_]+)'/gu;

/**
 * The statement around `at` (from the last `;` or backtick before it to the
 * next one after), and its conditions: the text from the read of
 * record_links on (its join's `on` and the `where`), never the select list
 * before it, where `ended_at is null` or a type test is only a column.
 */
function statementAt(text: string, at: number): { whole: string; conditions: string } {
  const before = Math.max(text.lastIndexOf(';', at), text.lastIndexOf('`', at));
  const ends = [text.indexOf(';', at), text.indexOf('`', at)].filter((i) => i !== -1);
  const after = ends.length === 0 ? text.length : Math.min(...ends);
  return { whole: text.slice(before + 1, after), conditions: text.slice(at, after) };
}

/** `ended_at is null` as a condition (after where, and or on), never as a selected column. */
const LIVE_ONLY = /\b(?:where|and|on)\s+(?:\w+\.)?ended_at\s+is\s+null\b/iu;
const ANY_OR = /\bor\b/iu;
/** A read that wants ended links (history) says so in its own text, with why. */
const ON_PURPOSE = /--\s*reads ended links on purpose:\s*\S/u;

/**
 * True when the statement leaves ended links out: its conditions ask for
 * `ended_at is null`, or read only link types that never end, with no `or`
 * anywhere that could let an ended link back in; or it says it reads ended
 * links on purpose.
 */
function skipsEnded({ whole, conditions }: { whole: string; conditions: string }): boolean {
  if (ON_PURPOSE.test(whole)) return true;
  if (ANY_OR.test(whole)) return false;
  if (LIVE_ONLY.test(conditions)) return true;
  const types = [...conditions.matchAll(TYPE_LITERAL)].map((match) => match[1]);
  return types.length > 0 && !types.includes(ENDING_TYPE);
}

/** Each read of record_links in `text` that keeps ended links, as `<file>:<line>`. */
function keepsEnded(file: string, text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(READ)) {
    const at = match.index;
    if (DELETE_BEFORE.test(text.slice(Math.max(0, at - 12), at))) continue;
    if (skipsEnded(statementAt(text, at))) continue;
    found.push(`${file}:${text.slice(0, at).split('\n').length}`);
  }
  return found;
}

function sources(): string[] {
  return execFileSync('git', ['ls-files', 'packages', 'apps', 'migrations'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => /\.(?:ts|tsx|sql)$/u.test(file));
}

function everyReadSkipsEnded(): void {
  const found = sources().flatMap((file) =>
    keepsEnded(file, readFileSync(join(root, file), 'utf8')),
  );
  expect(found).toEqual([]);
}

function onlyTheContactTypeEnds(): void {
  const migration = readFileSync(
    join(root, 'migrations/20261208090000_contact_links.sql'),
    'utf8',
  ).replaceAll(/\s+/gu, ' ');
  expect(migration).toContain(
    `add constraint record_links_only_contact_ends check (ended_at is null or link_type = '${ENDING_TYPE}')`,
  );
}

const KEEPS: readonly (readonly [string, string])[] = [
  [
    'a read with no type and no end',
    'select to_record_id from record_links where business_id = $1',
  ],
  [
    'a read of contact links that keeps ended ones',
    "select l.id from public.record_links l where l.link_type = 'contact'",
  ],
  [
    'a join that keeps ended links',
    'select r.id from records r join record_links l on l.to_record_id = r.id',
  ],
  [
    'a read of ended contact links',
    "select l.id from record_links l where l.link_type = 'contact' and l.ended_at is not null",
  ],
  [
    'a read that only selects ended_at',
    "select l.ended_at from record_links l where l.link_type = 'contact'",
  ],
  [
    'a read that keeps ended links through an or',
    "select l.id from record_links l where l.link_type = 'contact' and (l.ended_at is null or l.role = 'Owner')",
  ],
  [
    'a read that only selects whether a link is live',
    "select l.id, l.ended_at is null as live from record_links l where l.link_type = 'contact'",
  ],
  [
    'a read that selects a liveness joined by and',
    "select l.id, true and l.ended_at is null as live from record_links l where l.link_type = 'contact'",
  ],
  [
    'a read that only selects whether a link is of a type that never ends',
    "select l.id, l.link_type = 'blocks' as blocking from record_links l where l.business_id = $1",
  ],
];

const SKIPS: readonly (readonly [string, string])[] = [
  [
    'a read of blocks links',
    "select 1 from public.record_links l where l.link_type = 'blocks' and l.to_record_id = c.id",
  ],
  [
    'a read of live contact links',
    "select l.id from record_links l where l.link_type = 'contact' and l.ended_at is null",
  ],
  ['a purge', 'delete from record_links where business_id = $1'],
  [
    'a history read that says why',
    "select l.role from record_links l -- reads ended links on purpose: the link brought back\n where l.link_type = 'contact' and l.ended_at is not null",
  ],
];

describe('every read of record links leaves ended links out', () => {
  it('holds over every query in packages/, apps/ and migrations/', everyReadSkipsEnded);
  it('the schema lets only a contact link end', onlyTheContactTypeEnds);
  it.each(KEEPS)('names %s', (_name, query) => {
    expect(keepsEnded('q.ts', `\`${query}\``)).toEqual(['q.ts:1']);
  });
  it.each(SKIPS)('passes %s', (_name, query) => {
    expect(keepsEnded('q.ts', `\`${query}\``)).toEqual([]);
  });
});
