// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Reaction desired state is idempotent and person-owned, with tenant, staff, membership, join-window and lock-wait authority boundaries.
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, detailOf, type GroupWorld, type Who } from './c71-g-world.ts';
import { CHAT, writeAcrossChange } from './c71-d-lock-world.ts';
import { enrolCaller } from '../acceptance/cast.ts';
import { agentPath, bearer, call, personPath } from '../acceptance/world.ts';

// eslint-disable-next-line max-lines-per-function -- one isolated world exercises reaction authority and persistence
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Chat reactions', () => {
  let g: GroupWorld;
  beforeAll(async () => {
    g = await createGroupWorld('reactions');
  }, 180_000);
  afterAll(async () => {
    await g?.chat.harness.close();
  });
  async function message() {
    const sent = await g.say(g.chat.tess, 'A message to react to');
    expect(sent.status, sent.text).toBe(200);
    return String(detailOf(sent)['commentId']);
  }
  const reaction = async (who: Who, body: object) =>
    await call(
      g.chat.harness.world.api,
      personPath('alpha', '/chat/react'),
      { operationId: randomUUID(), ...body },
      bearer(who.token),
    );
  const react = async (who: Who, messageId: string, emoji = '👍', present = true) =>
    await reaction(who, { messageId, emoji, present });
  async function reactions(who: Who, id: string) {
    const answer = await g.as(who, 'chat.messages', { conversationId: g.conversationId });
    expect(answer.status, answer.text).toBe(200);
    const rows = answer.body['messages'] as { id: string; reactions: unknown }[];
    return rows.find((row) => row.id === id)?.reactions;
  }
  it('parallel and repeated adds count each person once and removals change only the caller', async () => {
    const id = await message();
    const { ada, mia } = g.chat.harness.world;
    const added = await Promise.all([react(ada, id), react(ada, id), react(mia, id)]);
    for (const answer of added) expect(answer.status, answer.text).toBe(200);
    expect(await reactions(ada, id)).toEqual([{ emoji: '👍', count: 2, mine: true }]);
    expect(await reactions(g.chat.tess, id)).toEqual([{ emoji: '👍', count: 2, mine: false }]);
    expect((await react(ada, id, '👍', false)).status).toBe(200);
    expect((await react(ada, id, '👍', false)).status).toBe(200);
    expect(await reactions(ada, id)).toEqual([{ emoji: '👍', count: 1, mine: false }]);
    expect(await reactions(mia, id)).toEqual([{ emoji: '👍', count: 1, mine: true }]);
    expect((await react(mia, id, '👍', false)).status).toBe(200);
    expect(await reactions(mia, id)).toEqual([]);
  });
  it('foreign businesses, clients, agents and non-members cannot react', async () => {
    const id = await message();
    expect((await react(g.zed, id)).code).toBe('NOT_FOUND');
    const { world, clients } = g.chat.harness;
    const foreign = await call(
      world.api,
      personPath('bravo', '/chat/react'),
      { operationId: randomUUID(), messageId: id, emoji: '👍', present: true },
      bearer(world.bea.token),
    );
    expect(foreign.code).toBe('NOT_FOUND');
    const client = clients.find((one) => one.businessKey === 'alpha');
    expect((await react({ token: String(client?.token) }, id)).body['refused']).toBe(true);
    expect(
      (
        await call(
          world.api,
          agentPath('alpha', '/chat/react'),
          { operationId: randomUUID(), messageId: id, emoji: '👍', present: true },
          bearer(world.agent.token),
        )
      ).body['refused'],
    ).toBe(true);
    expect(await reactions(g.chat.tess, id)).toEqual([]);
  });
  it('a delegated agent cannot react even with a live credential', async () => {
    const id = await message();
    const credential = await g.chat.agentCredential();
    const { world } = g.chat.harness;
    const answer = await call(
      world.api,
      agentPath('alpha', '/chat/react'),
      {
        operationId: randomUUID(),
        messageId: id,
        emoji: '👍',
        present: true,
      },
      { ...bearer(world.agent.token), [DELEGATION_HEADER]: credential },
    );
    expect(answer.body['refused']).toBe(true);
    expect(answer.text).not.toContain(id);
    expect(await reactions(g.chat.tess, id)).toEqual([]);
  });
  it('refuses unsupported emoji, absent desired state and another person operand', async () => {
    const id = await message();
    expect((await react(g.chat.tess, id, 'arbitrary')).code).toBe('FIELD_VALUE_INVALID');
    expect((await reaction(g.chat.tess, { messageId: id, emoji: '👍' })).body['refused']).toBe(
      true,
    );
    expect(
      (
        await reaction(g.chat.tess, {
          messageId: id,
          emoji: '👍',
          present: true,
          personId: g.zed.personId,
        })
      ).body['refused'],
    ).toBe(true);
  });
  it('a departed reader gets historical messages without later reaction data and cannot write', async () => {
    const { world } = g.chat.harness;
    const id = await message();
    expect((await react(world.mia, id)).status).toBe(200);
    expect((await g.as(world.mia, 'chat.leave', { conversationId: g.conversationId })).status).toBe(
      200,
    );
    expect((await react(world.ada, id, '❤️')).status).toBe(200);
    expect(await reactions(world.mia, id)).toEqual([]);
    expect((await react(world.mia, id)).code).toBe('NOT_FOUND');
    expect(
      (
        await g.as(world.ada, 'chat.change_members', {
          conversationId: g.conversationId,
          add: [world.mia.personId],
        })
      ).status,
    ).toBe(200);
    expect((await react(world.mia, id)).code).toBe('NOT_FOUND');
  });
  it('deleted messages and conversations cannot be reacted to or reveal counts', async () => {
    const id = await message();
    const { world } = g.chat.harness;
    await world.db.admin.execute(
      'update public.records set deleted_at = now(), deleted_by_actor_id = $3, trash_batch_id = $4 where business_id = $1 and id = $2',
      [world.alpha, id, g.chat.tess.actorId, randomUUID()],
    );
    expect((await react(g.chat.tess, id)).code).toBe('NOT_FOUND');
    expect(await reactions(g.chat.tess, id)).toBeUndefined();
    const group = await g.start(g.chat.tess, [world.ada.personId, world.mia.personId]);
    const conversationId = String(detailOf(group)['conversationId']);
    const sent = await g.say(
      g.chat.tess,
      'A live message in a deleted conversation',
      conversationId,
    );
    const messageId = String(detailOf(sent)['commentId']);
    await world.db.admin.execute(
      'update public.records set deleted_at = now(), deleted_by_actor_id = $3, trash_batch_id = $4 where business_id = $1 and id = $2',
      [world.alpha, conversationId, g.chat.tess.actorId, randomUUID()],
    );
    expect((await react(g.chat.tess, messageId)).code).toBe('NOT_FOUND');
    expect((await g.as(g.chat.tess, 'chat.messages', { conversationId })).code).toBe('NOT_FOUND');
  });
  it('reaction rows stay behind business row security even without a caller filter', async () => {
    const id = await message();
    expect((await react(g.chat.tess, id)).status).toBe(200);
    const { world } = g.chat.harness;
    const foreign = await world.db.app.withBusiness(
      world.bravo,
      async (tx) =>
        await tx.query('select message_id from public.chat_reactions where business_id = $1', [
          world.alpha,
        ]),
    );
    expect(foreign).toEqual([]);
  });
  it('authority lost during a conversation lock wait refuses the write', async () => {
    const { world } = g.chat.harness;
    const who = await enrolCaller(world.db, world.alpha, 'alpha', 'reaction-waiter', CHAT);
    expect(
      (
        await g.as(world.ada, 'chat.change_members', {
          conversationId: g.conversationId,
          add: [who.personId],
        })
      ).status,
    ).toBe(200);
    const id = await message();
    const answer = await writeAcrossChange(
      g.chat,
      `chat.conversation:${world.alpha}:${g.conversationId}`,
      async () => await react(who, id),
      async () => {
        await world.db.admin.execute(
          `update public.grants set revoked_at = greatest(now(), granted_at)
          where business_id = $1 and subject_id = $2 and collection = 'chat' and action = 'comment' and revoked_at is null`,
          [world.alpha, who.personId],
        );
      },
    );
    expect(answer.code).toBe('SCOPE_NOT_GRANTED');
    expect(await reactions(g.chat.tess, id)).toEqual([]);
  });
});
