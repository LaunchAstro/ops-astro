// SPDX-License-Identifier: AGPL-3.0-only
//
// The positive control recipes for the tag commands and the vocabulary read
// (MP-4-11, and #2209's archive and unarchive), kept beside `role-case-positive-body.ts`, which places them
// in its table.
//
// A harness, not a suite: nothing here runs on its own.

import { randomUUID } from 'node:crypto';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import type { Answer } from './world.ts';

/** What the recipes need of `role-case-bodies.ts`'s context, and nothing else. */
interface TagContext {
  asPerson(name: CommandName, body: Readonly<Record<string, unknown>>): Promise<Answer>;
  freshTask(title: string): Promise<{ readonly id: string }>;
}

type Prepared = { readonly body: Record<string, unknown> };

type TagCommand =
  | 'client_tag.rename'
  | 'client_tag.delete'
  | 'tag.create'
  | 'task.add_tag'
  | 'task.remove_tag'
  | 'tag.list'
  | 'tag.archive'
  | 'tag.unarchive';

/** A fresh name each call: the vocabulary takes a name once. */
const freshName = (): string => `tag ${randomUUID().slice(0, 8)}`;

/** A real client record and tag made through the commands, in the caller's business. */
export async function freshClientTag(context: Pick<TagContext, 'asPerson'>): Promise<string> {
  const client = await context.asPerson('client.create', { name: freshName() });
  if (client.code !== 'ok') throw new Error(`matrix: client.create refused ${client.code}`);
  const clientRecordId = (client.body['detail'] as Record<string, unknown>)['clientId'];
  const made = await context.asPerson('record.create', {
    type: 'client_tag',
    clientRecordId,
    fields: { name: freshName() },
  });
  if (made.code !== 'ok') throw new Error(`matrix: client tag creation refused ${made.code}`);
  return String((made.body['detail'] as Record<string, unknown>)['recordId']);
}

/**
 * The context person's tags on a fresh task (MP-4-11). Each recipe makes its
 * own tag, so a recipe run twice never meets its first run's name or row.
 */
export function tagRecipes(
  context: TagContext,
): Readonly<Record<TagCommand, () => Promise<Prepared>>> {
  const tag = async (): Promise<string> => {
    const made = await context.asPerson('tag.create', { name: freshName() });
    if (made.code !== 'ok') throw new Error(`matrix: tag.create refused ${made.code}`);
    return String((made.body['detail'] as Record<string, unknown>)['tagId']);
  };
  const task = async (): Promise<string> => (await context.freshTask('a task the admin tags')).id;
  return {
    'client_tag.rename': async () => ({
      body: { tagRecordId: await freshClientTag(context), name: freshName(), expectedRevision: 1 },
    }),
    'client_tag.delete': async () => ({
      body: { tagRecordId: await freshClientTag(context), expectedRevision: 1 },
    }),
    'tag.create': () => Promise.resolve({ body: { name: freshName() } }),
    'task.add_tag': async () => ({ body: { recordId: await task(), tagId: await tag() } }),
    'task.remove_tag': async () => {
      const body = { recordId: await task(), tagId: await tag() };
      const added = await context.asPerson('task.add_tag', body);
      if (added.code !== 'ok') throw new Error(`matrix: task.add_tag refused ${added.code}`);
      return { body };
    },
    'tag.list': () => Promise.resolve({ body: {} }),
    'tag.archive': async () => ({ body: { tagId: await tag() } }),
    'tag.unarchive': async () => {
      const body = { tagId: await tag() };
      const archived = await context.asPerson('tag.archive', body);
      if (archived.code !== 'ok') throw new Error(`matrix: tag.archive refused ${archived.code}`);
      return { body };
    },
  };
}

/** A tag of another business, written as its own admin would have (#2209's crossings). */
export async function seedForeignTag(
  admin: { execute(sql: string, values: readonly unknown[]): Promise<unknown> },
  business: string,
  by: { readonly actorId: string | null },
): Promise<string> {
  const tagId = randomUUID();
  await admin.execute(
    `insert into public.tags (business_id, id, name, actor_id) values ($1, $2, $3, $4)`,
    [business, tagId, freshName(), by.actorId],
  );
  return tagId;
}
