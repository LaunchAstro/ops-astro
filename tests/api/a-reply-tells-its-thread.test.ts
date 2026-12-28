// SPDX-License-Identifier: AGPL-3.0-only
//
// #4056, over the real HTTP routes: a reply tells the staff who wrote in its
// thread and can read it, once each, and nobody else. Who was told is read from
// the stored entries, so one raised in silence would show.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeListedMentions,
  closeTaskMentions,
  writeComment,
} from '../../packages/core-records/src/index.ts';
import { shareRecord } from '../../packages/core-records/src/authority/shares.ts';
import { lockConversation } from '../../packages/core-records/src/team/conversations.ts';
import { enrolCaller } from '../acceptance/cast.ts';
import { enrolExternal } from '../acceptance/world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { detailOf } from './c71-g-world.ts';
import {
  createReadMentionWorld,
  fine,
  grantOn,
  of,
  type ReadMentionWorld,
} from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('A reply in a thread', () => {
  let w: ReadMentionWorld;

  /** Everybody told of a message, by the entries as stored, with the reason. */
  const told = async (messageId: string): Promise<Readonly<Record<string, string>>> => {
    const rows = (await w.execute(
      'select recipient_person_id as who, reason from public.inbox_items where fact_id = $1',
      [messageId],
    )) as { readonly who: string; readonly reason: string }[];
    expect(new Set(rows.map((row) => row.who)).size).toBe(rows.length);
    return Object.fromEntries(rows.map((row) => [row.who, row.reason]));
  };
  /** A task's message by an actor no command would let write it here. */
  const firstBy = async (
    taskId: string,
    authorActorId: string,
    audience: 'internal' | 'client',
  ): Promise<string> => {
    const { db, alpha, spineAlpha } = w.g.chat.harness.world;
    return await db.app.withBusiness(alpha, async (tx) => {
      await tx.query('select 1 from public.records where id = $1 for update', [taskId]);
      return await writeComment(tx, spineAlpha.taskCommentTypeId, {
        taskId,
        authorActorId,
        commentType: audience === 'client' ? 'client' : 'note',
        audience,
        body: `first ${randomUUID()}`,
        source: 'api',
      });
    });
  };
  /** Zed on one task alone; what is returned takes it back. */
  const zedOn = async (id: string): Promise<() => Promise<void>> => {
    const grants = await grantOn(w, w.g.zed, id);
    return async () => {
      for (const grantId of grants) {
        // oxlint-disable-next-line no-await-in-loop -- one grant at a time
        fine(await w.g.as(w.ada, 'access.revoke', { grantId }));
      }
    };
  };

  beforeAll(async () => {
    w = await createReadMentionWorld('replytells');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('tells everyone who wrote in it once, less its author, and one it mentions has the mention', async () => {
    const { g, ada, mia, tess, say, room } = w;
    const id = await room([ada, mia, g.zed]);
    const root = await say(mia, id);
    expect(await told(root)).toEqual({});
    expect(await told(await say(mia, id, { parentId: root }))).toEqual({});
    expect(await told(await say(ada, id, { parentId: root }))).toEqual(of([mia, 'reply']));
    expect(await told(await say(g.zed, id, { parentId: root }))).toEqual(
      of([mia, 'reply'], [ada, 'reply']),
    );
    const last = await say(tess, id, { parentId: root, mentions: [g.zed.personId] });
    expect(await told(last)).toEqual(of([mia, 'reply'], [ada, 'reply'], [g.zed, 'mention']));
    // Another thread of the same place tells none of them.
    const other = await say(tess, id);
    expect(await told(await say(ada, id, { parentId: other }))).toEqual(of([tess, 'reply']));
  });

  it('follows staff alone: neither an agent nor a client’s person who began the thread', async () => {
    const { g, ada, mia, comment } = w;
    const { world } = g.chat.harness;
    const { id } = await g.chat.harness.freshTask('who follows');
    const agents = await firstBy(id, world.agent.actorId, 'internal');
    expect(await told(await comment(ada, id, { parentId: agents }))).toEqual({});
    expect(await told(await comment(mia, id, { parentId: agents }))).toEqual(of([ada, 'reply']));

    const ext = await enrolExternal(world);
    const shared = await world.db.app.withBusiness(
      world.alpha,
      async (tx) =>
        await shareRecord(
          tx,
          { personId: String(ada.personId), actorId: String(ada.actorId) },
          { collection: 'task', recordId: id, personId: String(ext.personId) },
        ),
    );
    expect(shared.ok).toBe(true);
    const clients = await firstBy(id, String(ext.actorId), 'client');
    const answer = { audience: 'client', commentType: 'client', parentId: clients };
    expect(await told(await comment(ada, id, answer))).toEqual({});
    expect(await told(await comment(mia, id, answer))).toEqual(of([ada, 'reply']));
    expect(fine(await g.as(ext, 'inbox.count')).body['owed']).toBe(0);
  });

  it('passes over a follower who cannot read it, saves it, and says nothing of them', async () => {
    const { g, ada, mia, revisionOf, comment, say, room } = w;
    const { id } = await g.chat.harness.freshTask('lost task');
    const lose = await zedOn(id);
    const root = await comment(g.zed, id);
    expect(await told(await comment(mia, id, { parentId: root }))).toEqual(of([g.zed, 'reply']));
    await lose();
    const answer = fine(
      await g.as(ada, 'task.comment', {
        recordId: id,
        expectedRevision: await revisionOf(id),
        body: 'still saved',
        audience: 'internal',
        parentId: root,
      }),
    );
    expect(await told(String(detailOf(answer)['commentId']))).toEqual(of([mia, 'reply']));
    expect(answer.text).not.toContain(String(g.zed.personId));

    // Out of the conversation, then back in after the thread began.
    const place = await room([mia, g.zed]);
    const first = await say(g.zed, place);
    const change = { conversationId: place };
    fine(await g.as(w.tess, 'chat.change_members', { ...change, remove: [g.zed.personId] }));
    expect(await told(await say(mia, place, { parentId: first }))).toEqual({});
    fine(await g.as(w.tess, 'chat.change_members', { ...change, add: [g.zed.personId] }));
    expect(await told(await say(w.tess, place, { parentId: first }))).toEqual(of([mia, 'reply']));
  });

  it('shows neither the entry nor its count once access is lost, nor after a rejoin', async () => {
    const { g, mia, tess, entryOf, owed, comment, say, room } = w;
    const { id } = await g.chat.harness.freshTask('told, then lost');
    const lose = await zedOn(id);
    const place = await room([mia, g.zed]);
    const before = await owed(g.zed);
    const onTask = await comment(mia, id, { parentId: await comment(g.zed, id) });
    const inChat = await say(mia, place, { parentId: await say(g.zed, place) });
    expect((await entryOf(g.zed, onTask))?.reason).toBe('reply');
    expect((await entryOf(g.zed, inChat))?.reason).toBe('reply');
    expect(await owed(g.zed)).toBe(before + 2);
    await lose();
    fine(
      await g.as(tess, 'chat.change_members', { conversationId: place, remove: [g.zed.personId] }),
    );
    expect(await owed(g.zed)).toBe(before);
    const read = fine(await g.as(g.zed, 'inbox.read')).text;
    for (const hidden of [onTask, inChat, id, place]) expect(read).not.toContain(hidden);
    fine(await g.as(tess, 'chat.change_members', { conversationId: place, add: [g.zed.personId] }));
    expect(await entryOf(g.zed, inChat)).toBeUndefined();
    expect(await owed(g.zed)).toBe(before);
  });

  it('is hidden from one no longer staff, whatever they may still read of the task', async () => {
    const { g, mia, execute, stored, entryOf, comment, postedAt } = w;
    const { db, alpha } = g.chat.harness.world;
    // Nothing across the business: with that and no membership, the door is shut before the bell.
    const none = { membership: true, actions: [], collections: [] };
    const lee = await enrolCaller(db, alpha, 'alpha', 'lee', none);
    const { id } = await g.chat.harness.freshTask('a team note');
    await grantOn(w, lee, id);
    const parentId = await comment(lee, id);
    const first = await comment(mia, id, { parentId });
    const said = await comment(mia, id, { parentId });
    const itemId = String((await entryOf(lee, said))?.id);
    const upTo = { at: new Date(await postedAt(id, first)), seen: 1 };
    // The door refuses both marks to a person outside, so each close is asked directly, of one.
    const closes = async (): Promise<readonly number[]> =>
      await db.app.withBusiness(alpha, async (tx) => [
        await closeListedMentions(tx, String(lee.personId), [itemId]),
        await closeTaskMentions(tx, String(lee.personId), { taskId: id, upTo, audience: null }),
      ]);
    const ended = 'update public.memberships set active = false, ended_at = now()';
    await execute(`${ended} where person_id = $1`, [lee.personId]);
    expect(fine(await g.as(lee, 'task.read', { recordId: id })).status).toBe(200);
    expect(await entryOf(lee, said)).toBeUndefined();
    expect(fine(await g.as(lee, 'inbox.count')).body['owed']).toBe(0);
    expect((await g.as(lee, 'inbox.seen', { itemId })).code).toBe('NOT_FOUND');
    expect(await closes()).toEqual([0, 0]);
    expect([await stored(lee, first), await stored(lee, said)]).toEqual(['open', 'open']);
    // Staff again, the same calls close both: their standing alone held them.
    const again = 'update public.memberships set active = true, ended_at = null';
    await execute(`${again} where person_id = $1`, [lee.personId]);
    expect(await closes()).toEqual([1, 1]);
  });

  it('raises nothing for one removed from the conversation while it waits', async () => {
    const { g, ada, mia, say, room } = w;
    const { world } = g.chat.harness;
    const id = await room([ada, mia, g.zed]);
    const root = await say(g.zed, id);
    await say(ada, id, { parentId: root });
    const removal = await hold(world.db.appUrl, world.alpha, async (tx) => {
      await lockConversation(tx, id);
      await tx.query(
        `update public.team_conversation_members set left_at = now()
          where business_id = $1 and conversation_id = $2 and person_id = $3`,
        [tx.businessId, id, g.zed.personId],
      );
    });
    const sending = say(mia, id, { parentId: root });
    try {
      await waitingOn(world.db.admin, 'advisory', 'pg_advisory_xact_lock');
    } finally {
      await removal.letGo();
    }
    expect(await told(await sending)).toEqual(of([ada, 'reply']));
  });

  it('sent twice as one operation, raises one entry', async () => {
    const { g, ada, mia, comment, revisionOf } = w;
    const { id } = await g.chat.harness.freshTask('pressed twice');
    const send = {
      operationId: randomUUID(),
      recordId: id,
      parentId: await comment(ada, id),
      expectedRevision: await revisionOf(id),
      body: 'once',
      audience: 'internal',
    };
    const [first, again] = [
      fine(await g.as(mia, 'task.comment', send)),
      fine(await g.as(mia, 'task.comment', send)),
    ];
    const replyId = String(detailOf(first)['commentId']);
    expect(detailOf(again)['commentId']).toBe(replyId);
    expect(await told(replyId)).toEqual(of([ada, 'reply']));
  });

  it('closes as a mention does: its thread shown, its task read, marked, opened or deleted', async () => {
    const { g, ada, mia, entryOf, stored, say, atOf, markChat, room } = w;
    const { revisionOf, comment, postedAt } = w;
    const place = await room([ada, mia]);
    const root = await say(ada, place);
    const inside = await say(mia, place, { parentId: root });
    const at = await atOf(ada, place, inside);
    fine(await markChat(ada, place, at));
    expect(await stored(ada, inside)).toBe('open');
    fine(await markChat(ada, place, at, root));
    expect(await stored(ada, inside)).toBe('cleared');
    expect(await entryOf(ada, inside)).toMatchObject({ reason: 'reply', counted: false });

    const { id } = await g.chat.harness.freshTask('closing replies');
    const above = await comment(ada, id);
    const reply = async (): Promise<string> => await comment(mia, id, { parentId: above });
    const read = await reply();
    fine(await g.as(ada, 'task.mark_read', { recordId: id, upTo: await postedAt(id, read) }));
    const marked = await reply();
    fine(await g.as(ada, 'inbox.mark_read', { itemIds: [(await entryOf(ada, marked))?.id] }));
    const opened = await reply();
    fine(await g.as(ada, 'inbox.seen', { itemId: (await entryOf(ada, opened))?.id }));
    const deleted = await reply();
    fine(
      await g.as(mia, 'task.delete_comment', {
        recordId: id,
        expectedRevision: await revisionOf(id),
        commentId: deleted,
      }),
    );
    const states = [read, marked, opened, deleted].map(async (one) => await stored(ada, one));
    expect(await Promise.all(states)).toEqual(['cleared', 'cleared', 'cleared', 'withdrawn']);
  });

  it('is no category of the notification settings, as it is never emailed', async () => {
    const quiet = async (category: string): Promise<string | undefined> =>
      (
        await w.g.as(w.ada, 'notifications.set_channel', {
          channel: 'email',
          mode: 'off',
          category,
        })
      ).code;
    expect(await quiet('reply')).toBe('FIELD_VALUE_INVALID');
    expect(await quiet('mention')).toBe('DEPENDENCY_NOT_LANDED');
  });
});
