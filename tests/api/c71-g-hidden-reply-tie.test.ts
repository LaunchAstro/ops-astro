// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a group read receipt for a hidden reply in the same millisecond counts the next visible post unread, and marking twice changes nothing
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessageView } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, detailOf, type GroupWorld, type Who } from './c71-g-world.ts';

async function messages(g: GroupWorld, reader: Who, conversationId: string) {
  const read = await g.as(reader, 'chat.messages', { conversationId });
  expect(read.status, read.text).toBe(200);
  return read.body['messages'] as ChatMessageView[];
}

async function post(g: GroupWorld, conversationId: string, parentId?: string) {
  const sent = await g.as(g.chat.tess, 'chat.send_group', {
    conversationId,
    body: parentId === undefined ? 'Post' : 'Reply',
    ...(parentId === undefined ? {} : { parentId }),
  });
  expect(sent.status, sent.text).toBe(200);
  return String(detailOf(sent)['commentId']);
}

// Use the same stored precision as the direct-message tie fixture. Keep write order intact.
async function collide(g: GroupWorld, id: string, at: string) {
  const { world } = g.chat.harness;
  const changed = await world.db.admin.execute(
    `update public.records set data = jsonb_set(data, '{posted_at}', to_jsonb($3::text))
      where business_id = $1 and id = $2 returning id`,
    [world.alpha, id, at],
  );
  expect(changed).toEqual([{ id }]);
}

async function joinedRoom(g: GroupWorld, name: string) {
  const { ada, mia } = g.chat.harness.world;
  const start = await g.start(g.chat.tess, [ada.personId, mia.personId], name);
  expect(start.status, start.text).toBe(200);
  const conversationId = String(detailOf(start)['conversationId']);
  const root = await post(g, conversationId);
  const joined = await g.as(ada, 'chat.change_members', { conversationId, add: [g.zed.personId] });
  expect(joined.status, joined.text).toBe(200);
  expect(await messages(g, g.zed, conversationId)).toEqual([]);
  return { conversationId, root };
}

async function snapshot(g: GroupWorld, order: 'reply first' | 'post first') {
  const { conversationId, root } = await joinedRoom(g, order);
  const first = await post(g, conversationId, order === 'reply first' ? root : undefined);
  const { mia } = g.chat.harness.world;
  const at = (await messages(g, mia, conversationId)).at(-1)?.at;
  if (at === undefined) throw new Error('First post after join missing');
  const second = await post(g, conversationId, order === 'post first' ? root : undefined);
  await collide(g, second, at);

  const all = await messages(g, mia, conversationId);
  expect(all.map((m) => m.id)).toEqual([root, first, second]);
  expect(all[1]?.at).toBe(all[2]?.at);
  const visible = order === 'reply first' ? second : first;
  const seen = await messages(g, g.zed, conversationId);
  expect(seen.map((m) => m.id)).toEqual([visible]);
  const upTo = seen[0]?.at;
  if (upTo === undefined) throw new Error('Visible post missing');
  expect((await g.viewOf(g.zed, conversationId))?.unread).toBe(1);
  return { conversationId, upTo, at, visible };
}

async function mark(g: GroupWorld, conversationId: string, upTo: string) {
  const answer = await g.as(g.zed, 'chat.mark_read', { conversationId, upTo });
  expect(answer.status, answer.text).toBe(200);
  return (await g.viewOf(g.zed, conversationId))?.unread;
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('C71-G visible read positions', () => {
  let g: GroupWorld;
  beforeAll(async () => {
    g = await createGroupWorld('visibletie');
  }, 180_000);
  afterAll(async () => {
    await g?.chat.harness.close();
  });

  it.each(['post first', 'reply first'] as const)(
    'marking the only visible post twice clears unread with a tied hidden reply, %s',
    async (order) => {
      const { conversationId, upTo } = await snapshot(g, order);
      const first = await mark(g, conversationId, upTo);
      const repeat = await mark(g, conversationId, upTo);
      expect({ first, repeat }).toEqual({ first: 0, repeat: 0 });
    },
  );

  it('an older receipt leaves a later visible post in the same millisecond unread', async () => {
    const { conversationId, upTo, at, visible } = await snapshot(g, 'reply first');
    const later = await post(g, conversationId);
    await collide(g, later, at);
    const stale = await mark(g, conversationId, upTo);
    const seen = await messages(g, g.zed, conversationId);
    expect(seen.map((m) => m.id)).toEqual([visible, later]);
    const latest = seen.at(-1)?.at;
    if (latest === undefined) throw new Error('Later post missing');
    const current = await mark(g, conversationId, latest);
    expect({ stale, current }).toEqual({ stale: 1, current: 0 });
  });
});
