// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, detailOf, type GroupWorld, type Who } from './c71-g-world.ts';
import { bearer, call, personPath } from '../acceptance/world.ts';

// eslint-disable-next-line max-lines-per-function -- one isolated world covers thread visibility and authority
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Chat reply threads', () => {
  let g: GroupWorld;
  beforeAll(async () => {
    g = await createGroupWorld('threads');
  }, 180_000);
  afterAll(async () => {
    await g?.chat.harness.close();
  });
  const reply = async (who: Who, parentId: unknown, conversationId = g.conversationId) =>
    await call(
      g.chat.harness.world.api,
      personPath('alpha', '/chat/send_group'),
      {
        operationId: randomUUID(),
        conversationId,
        body: 'A threaded reply',
        parentId,
      },
      bearer(who.token),
    );
  async function root() {
    return String(detailOf(await g.say(g.chat.tess, 'Thread root'))['commentId']);
  }
  async function messages(who: Who) {
    const answer = await g.as(who, 'chat.messages', { conversationId: g.conversationId });
    expect(answer.status, answer.text).toBe(200);
    return answer.body['messages'] as { id: string; parentId: string | null }[];
  }
  it('uses the existing comment parent and returns one-level replies with roots', async () => {
    const parentId = await root();
    const sent = await reply(g.chat.tess, parentId);
    expect(sent.status, sent.text).toBe(200);
    const id = String(detailOf(sent)['commentId']);
    expect((await messages(g.chat.tess)).find((m) => m.id === id)?.parentId).toBe(parentId);
    expect((await messages(g.chat.tess)).find((m) => m.id === parentId)?.parentId).toBeNull();
    const { world } = g.chat.harness;
    expect(
      await world.db.admin.execute(
        'select uuid_3::text as parent from public.records where business_id=$1 and id=$2',
        [world.alpha, id],
      ),
    ).toEqual([{ parent: parentId }]);
    expect((await reply(g.chat.tess, id)).code).toBe('NOT_FOUND');
  });
  it('rejects missing, malformed and other-conversation parents without writing', async () => {
    const parentId = await root();
    const other = String(detailOf(await g.start(g.chat.tess, [g.zed.personId]))['conversationId']);
    expect((await reply(g.chat.tess, parentId, other)).code).toBe('NOT_FOUND');
    expect((await reply(g.chat.tess, randomUUID())).code).toBe('NOT_FOUND');
    expect((await reply(g.chat.tess, 'not-an-id')).body['refused']).toBe(true);
    expect((await reply(g.chat.tess, { id: parentId })).body['refused']).toBe(true);
  });
  it('non-members and foreign businesses cannot name a parent', async () => {
    const parentId = await root();
    expect((await reply(g.zed, parentId)).code).toBe('NOT_FOUND');
    const { world } = g.chat.harness;
    const answer = await call(
      world.api,
      personPath('bravo', '/chat/send_group'),
      {
        operationId: randomUUID(),
        conversationId: g.conversationId,
        body: 'Foreign reply',
        parentId,
      },
      bearer(world.bea.token),
    );
    expect(answer.code).toBe('NOT_FOUND');
    expect(answer.text).not.toContain(parentId);
  });
  it('joining after the root hides its later replies, unread counts and reaction access', async () => {
    const parentId = await root();
    const { world } = g.chat.harness;
    expect(
      (
        await g.as(world.ada, 'chat.change_members', {
          conversationId: g.conversationId,
          add: [g.zed.personId],
        })
      ).status,
    ).toBe(200);
    const before = await g.viewOf(g.zed);
    const sent = await reply(g.chat.tess, parentId);
    expect(sent.status, sent.text).toBe(200);
    const id = String(detailOf(sent)['commentId']);
    expect((await messages(g.zed)).some((m) => m.id === id || m.id === parentId)).toBe(false);
    expect((await g.viewOf(g.zed))?.unread).toBe(before?.unread);
    expect((await reply(g.zed, parentId)).code).toBe('NOT_FOUND');
    expect(
      (await g.as(g.zed, 'chat.react', { messageId: id, emoji: '👍', present: true })).code,
    ).toBe('NOT_FOUND');
  });
  it('a rejoin cannot reveal replies whose root belongs to the old membership window', async () => {
    const parentId = await root();
    const { world } = g.chat.harness;
    expect((await g.as(world.mia, 'chat.leave', { conversationId: g.conversationId })).status).toBe(
      200,
    );
    expect(
      (
        await g.as(world.ada, 'chat.change_members', {
          conversationId: g.conversationId,
          add: [world.mia.personId],
        })
      ).status,
    ).toBe(200);
    const sent = await reply(g.chat.tess, parentId);
    expect(sent.status, sent.text).toBe(200);
    expect((await messages(world.mia)).some((m) => m.id === detailOf(sent)['commentId'])).toBe(
      false,
    );
    expect((await reply(world.mia, parentId)).code).toBe('NOT_FOUND');
  });
  it('trashing the root hides later replies and refuses new ones', async () => {
    const parentId = await root();
    const sent = await reply(g.chat.tess, parentId);
    expect(sent.status, sent.text).toBe(200);
    const { world } = g.chat.harness;
    await world.db.admin.execute(
      'update public.records set deleted_at=now(), deleted_by_actor_id=$3, trash_batch_id=$4 where business_id=$1 and id=$2',
      [world.alpha, parentId, g.chat.tess.actorId, randomUUID()],
    );
    expect((await messages(g.chat.tess)).some((m) => m.id === detailOf(sent)['commentId'])).toBe(
      false,
    );
    expect((await reply(g.chat.tess, parentId)).code).toBe('NOT_FOUND');
  });
});
