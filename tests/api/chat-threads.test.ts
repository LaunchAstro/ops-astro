// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: One-level replies require a same-conversation readable root across join windows, deletion and tenant boundaries.
import { enrolCaller } from '../acceptance/cast.ts';
import { CHAT, writeAcrossChange } from './c71-d-lock-world.ts';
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
  it('direct replies use the same parent path and retrying posts only once', async () => {
    const { world } = g.chat.harness;
    const sent = await g.as(g.chat.tess, 'chat.send_direct', {
      teammateId: world.ada.personId,
      body: 'Direct root',
    });
    const parentId = String(detailOf(sent)['commentId']);
    const body = {
      operationId: randomUUID(),
      teammateId: world.ada.personId,
      body: 'Direct reply',
      parentId,
    };
    const send = async () =>
      await call(
        world.api,
        personPath('alpha', '/chat/send_direct'),
        body,
        bearer(g.chat.tess.token),
      );
    const first = await send();
    expect(first.status, first.text).toBe(200);
    expect((await send()).body).toEqual(first.body);
    const read = await g.as(world.ada, 'chat.messages', {
      conversationId: detailOf(sent)['conversationId'],
    });
    const rows = read.body['messages'] as { parentId: string | null }[];
    expect(rows.filter((m) => m.parentId === parentId)).toHaveLength(1);
  });
  it('mentioning someone who joined after the root refuses the whole reply', async () => {
    const parentId = await root();
    const { world } = g.chat.harness;
    const late = await enrolCaller(world.db, world.alpha, 'alpha', 'late-thread-reader', CHAT);
    await g.as(world.ada, 'chat.change_members', {
      conversationId: g.conversationId,
      add: [late.personId],
    });
    const answer = await g.as(g.chat.tess, 'chat.send_group', {
      conversationId: g.conversationId,
      body: 'Do not notify an unreadable root',
      parentId,
      mentions: [late.personId],
    });
    expect(answer.code).toBe('MENTION_NOT_READABLE');
    expect(await g.bodiesOf(g.chat.tess)).not.toContain('Do not notify an unreadable root');
  });
  it('a reply mention becomes withheld when its root is trashed', async () => {
    const parentId = await root();
    const { world } = g.chat.harness;
    const sent = await g.as(g.chat.tess, 'chat.send_group', {
      conversationId: g.conversationId,
      body: 'A readable thread mention',
      parentId,
      mentions: [world.ada.personId],
    });
    expect(sent.status, sent.text).toBe(200);
    const inbox = async () =>
      (await g.as(world.ada, 'inbox.read')).body['inbox'] as {
        id: string;
        factId?: string;
        access: string;
      }[];
    const entry = (await inbox()).find((one) => one.factId === detailOf(sent)['commentId']);
    expect(entry?.access).toBe('readable');
    await world.db.admin.execute(
      'update public.records set deleted_at=now(), deleted_by_actor_id=$3, trash_batch_id=$4 where business_id=$1 and id=$2',
      [world.alpha, parentId, g.chat.tess.actorId, randomUUID()],
    );
    expect((await inbox()).find((one) => one.id === entry?.id)).toBeUndefined();
    expect((await g.as(world.ada, 'inbox.seen', { itemId: entry?.id })).body['refused']).toBe(true);
  });
  it('access revoked during a conversation lock wait refuses a reply', async () => {
    const { world } = g.chat.harness;
    const who = await enrolCaller(world.db, world.alpha, 'alpha', 'thread-waiter', CHAT);
    await g.as(world.ada, 'chat.change_members', {
      conversationId: g.conversationId,
      add: [who.personId],
    });
    const parentId = await root();
    const answer = await writeAcrossChange(
      g.chat,
      `chat.conversation:${world.alpha}:${g.conversationId}`,
      async () => await reply(who, parentId),
      async () => {
        await world.db.admin.execute(
          "update public.grants set revoked_at = greatest(now(), granted_at) where business_id=$1 and subject_id=$2 and collection='chat' and action='comment' and revoked_at is null",
          [world.alpha, who.personId],
        );
      },
    );
    expect(answer.code).toBe('SCOPE_NOT_GRANTED');
  });
});
