// SPDX-License-Identifier: AGPL-3.0-only
//
// What the client tag proofs ask the C32 clients world over the real
// application: a client tag is a record of the `client_tag` type, its name
// once per business whatever its case, kept apart from task tags (the
// `tags` table). `record.create` of type `client_tag` names a client and a
// tag name: it takes the business's tag of that name, or makes it, and adds
// it to the client. `record.link` and `record.unlink` add and remove a tag
// the business has, naming the client as `recordId` and the tag as
// `tagRecordId`. `client_tag.list` reads the business's client tags. Every
// name is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { Answer } from '../acceptance/world.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';
import { send, type Caller } from './client-contacts-commands-world.ts';

/** The refusal for a tag this business does not hold as a client tag. */
export const NO_TAG = { status: 404, code: 'CLIENT_TAG_NOT_FOUND' };

type Body = Readonly<Record<string, unknown>>;

/** Each client tag command's path and body, by what it does. */
export const TAG = {
  add: (clientId: string, name: unknown): readonly [string, Body] => [
    '/record/create',
    { type: 'client_tag', clientRecordId: clientId, fields: { name } },
  ],
  link: (clientId: string, tagId: string): readonly [string, Body] => [
    '/record/link',
    { recordId: clientId, tagRecordId: tagId },
  ],
  unlink: (clientId: string, tagId: string): readonly [string, Body] => [
    '/record/unlink',
    { recordId: clientId, tagRecordId: tagId },
  ],
} as const;

export const unique = (name: string): string => `${name} ${randomUUID().slice(0, 6)}`;

const detailOf = (answer: { readonly body: Body }): Body =>
  answer.body['detail'] as Readonly<Record<string, unknown>>;

/** The tag id an applied `record.create` of a client tag answers. */
export const tagIdOf = (answer: { readonly body: Body }): string =>
  String(detailOf(answer)['recordId']);

/** A tag named `name` added to a client by Ada (or `caller`); the add must apply. */
export async function addTag(clientId: string, name: string, caller: Caller = {}): Promise<string> {
  const answer = await send(TAG.add(clientId, name), caller);
  expect(outcome(answer), `add ${name}`).toEqual({ status: 200, code: 'ok' });
  return tagIdOf(answer);
}

/** The business's client tags as `client_tag.list` answers them for `token`. */
export const listClientTags = async (token: string, key = 'alpha'): Promise<Answer> =>
  await as('/client_tag/list', {}, token, key);

const TAG_TABLES = [
  'records',
  'record_links',
  'record_types',
  'field_defs',
  'clients',
  'tags',
] as const;

/**
 * Every row of every business in each table a tag command may touch, as one
 * digest per table: a refusal leaves each as it was. The audit trail is left
 * out, because a refusal is itself audited.
 */
export const stored = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    TAG_TABLES.map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

export interface TagRow {
  readonly tag: string;
  readonly name: string;
}

/** Every tag linked to one client, by name. */
export const tagsOf = async (clientId: string): Promise<readonly TagRow[]> =>
  await harness.world.db.admin.execute<TagRow>(
    `select l.to_record_id::text as tag, r.data->>'name' as name
       from public.record_links l
       join public.records r on r.business_id = l.business_id and r.id = l.to_record_id
      where l.link_type = 'tag' and l.from_record_id = $1
      order by lower(r.data->>'name'), l.to_record_id`,
    [clientId],
  );

/** How many client tag records of one name, in any case, the database holds. */
export async function tagRecordCount(name: string): Promise<number> {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    `select count(*)::int as n from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
      where t.key = 'client_tag' and lower(r.data->>'name') = lower($1)`,
    [name],
  );
  return row?.n ?? 0;
}

/** A tag record's type and stored name, or undefined when there is none. */
export async function tagRecord(
  tagId: string,
): Promise<{ readonly type: string; readonly data: unknown } | undefined> {
  const [row] = await harness.world.db.admin.execute<{
    readonly type: string;
    readonly data: unknown;
  }>(
    `select t.key as type, r.data
       from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
      where r.id = $1 and r.deleted_at is null`,
    [tagId],
  );
  return row;
}
