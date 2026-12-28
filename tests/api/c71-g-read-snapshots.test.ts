// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: group read snapshots skip a reply to a pre-rejoin root, and a receipt for a reply hidden by root trash leaves a later tied post unread
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessageView } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, detailOf, type GroupWorld } from './c71-g-world.ts';

async function snapshot(g: GroupWorld, conversationId: string) {
  const { mia } = g.chat.harness.world;
  const read = await g.as(mia, 'chat.messages', { conversationId });
  expect(read.status, read.text).toBe(200);
  const rows = read.body['messages'] as ChatMessageView[];
  const last = rows.at(-1);
  if (last === undefined) throw new Error('Expected a message for Mia');
  return { ids: rows.map((message) => message.id), at: last.at, id: last.id };
}

async function mark(g: GroupWorld, conversationId: string, upTo: string) {
  const { mia } = g.chat.harness.world;
  const result = await g.as(mia, 'chat.mark_read', { conversationId, upTo });
  expect(result.status, result.text).toBe(200);
  return await g.viewOf(mia, conversationId);
}

async function sendAt(g: GroupWorld, conversationId: string, at: string, parentId?: string) {
  const { world } = g.chat.harness;
  const sent = await g.as(g.chat.tess, 'chat.send_group', {
    conversationId,
    body: 'Tied message',
    ...(parentId === undefined ? {} : { parentId }),
  });
  expect(sent.status, sent.text).toBe(200);
  const id = String(detailOf(sent)['commentId']);
  const changed = await world.db.admin.execute(
    `update public.records set data = jsonb_set(data, '{posted_at}', to_jsonb($3::text))
      where business_id = $1 and id = $2 returning id`,
    [world.alpha, id, at],
  );
  expect(changed).toEqual([{ id }]);
  return id;
}

async function rejoined(g: GroupWorld) {
  const { conversationId } = g;
  const { mia, ada } = g.chat.harness.world;
  const old = await snapshot(g, conversationId);
  expect((await g.as(mia, 'chat.leave', { conversationId })).status).toBe(200);
  const joined = await g.as(ada, 'chat.change_members', { conversationId, add: [mia.personId] });
  expect(joined.status, joined.text).toBe(200);
  expect((await mark(g, conversationId, old.at))?.lastRead).toBeNull();
  expect((await g.say(g.chat.tess, 'New root')).status).toBe(200);
  const first = await snapshot(g, conversationId);
  await sendAt(g, conversationId, first.at, old.id);
  const reply = await sendAt(g, conversationId, first.at, first.id);
  const pair = await snapshot(g, conversationId);
  expect(pair.ids).toEqual([first.id, reply]);
  expect(pair.at).toBe(`${first.at.slice(0, -1)}002Z`);
  const later = await sendAt(g, conversationId, first.at);
  const latest = await snapshot(g, conversationId);
  expect(latest.ids).toEqual([first.id, reply, later]);
  expect(latest.at).toBe(`${first.at.slice(0, -1)}003Z`);
  expect((await mark(g, conversationId, first.at))?.unread).toBe(2);
  expect(await mark(g, conversationId, pair.at)).toMatchObject({ unread: 1, lastRead: first.at });
  expect((await mark(g, conversationId, latest.at))?.unread).toBe(0);
  expect((await mark(g, conversationId, pair.at))?.unread).toBe(0);
}

async function lostReply(g: GroupWorld) {
  const { world } = g.chat.harness;
  const start = await g.start(g.chat.tess, [world.ada.personId, world.mia.personId], 'Trash');
  expect(start.status, start.text).toBe(200);
  const conversationId = String(detailOf(start)['conversationId']);
  expect((await g.say(g.chat.tess, 'Root', conversationId)).status).toBe(200);
  const root = await snapshot(g, conversationId);
  expect((await mark(g, conversationId, root.at))?.unread).toBe(0);
  const at = new Date(Date.parse(root.at) + 1).toISOString();
  const reply = await sendAt(g, conversationId, at, root.id);
  const before = await snapshot(g, conversationId);
  expect(before.ids).toEqual([root.id, reply]);
  await world.db.admin.execute(
    `update public.records set deleted_at = now(), deleted_by_actor_id = $3, trash_batch_id = $4
      where business_id = $1 and id = $2`,
    [world.alpha, root.id, g.chat.tess.actorId, randomUUID()],
  );
  const later = await sendAt(g, conversationId, at);
  const after = await snapshot(g, conversationId);
  expect(after.ids).toEqual([later]);
  expect(after.at).toBe(before.at);
  expect(await mark(g, conversationId, before.at)).toMatchObject({ unread: 1, lastRead: root.at });
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('C71-G read snapshots', () => {
  let g: GroupWorld;
  beforeAll(async () => {
    g = await createGroupWorld('readsnapshots');
  }, 180_000);
  afterAll(async () => {
    await g?.chat.harness.close();
  });

  it('skips a reply to a pre-rejoin root between a visible post and its visible reply', async () => {
    await rejoined(g);
  });

  it('a receipt for a reply hidden by root trash leaves a later tied post unread', async () => {
    await lostReply(g);
  });
});
