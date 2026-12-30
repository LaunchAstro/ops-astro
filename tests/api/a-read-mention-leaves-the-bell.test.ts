// SPDX-License-Identifier: AGPL-3.0-only
//
// #4055: a mention closes when its reader's own mark-read call says its message
// was shown, and by nothing else. Chat's messages, and the bell's own list.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InboxEntry } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { detailOf } from './c71-g-world.ts';
import { createReadMentionWorld, fine, type ReadMentionWorld } from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('A read mention', () => {
  let w: ReadMentionWorld;

  beforeAll(async () => {
    w = await createReadMentionWorld('readmention');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('closes as cleared by its reader, seen, and moves to Closed', async () => {
    const { ada, mia, entryOf, owed, say, atOf, markChat, room } = w;
    const id = await room();
    const said = await say(mia, id, { mentions: [ada.personId] });
    const before = await owed(ada);
    fine(await markChat(ada, id, await atOf(ada, id, said)));
    expect(await entryOf(ada, said)).toMatchObject({
      workState: 'cleared',
      counted: false,
      closedByPersonId: ada.personId,
      seenAt: expect.any(String),
    });
    expect(await owed(ada)).toBe(before - 1);
  });

  it('your own send closes no mention you never saw, nor does a mark-read whose upTo is older', async () => {
    const { g, ada, mia, entryOf, stored, say, atOf, markChat, room } = w;
    const id = await room();
    const old = await say(mia, id);
    const upTo = await atOf(ada, id, old);
    const said = await say(mia, id, { mentions: [ada.personId] });
    await say(ada, id);
    // The send moved the marker past it: nothing is unread, and it still counts.
    expect((await g.viewOf(ada, id))?.unread).toBe(0);
    expect(await entryOf(ada, said)).toMatchObject({ workState: 'open', counted: true });
    fine(await markChat(ada, id, upTo));
    expect(await entryOf(ada, said)).toMatchObject({ workState: 'open', counted: true });
    // Read at last, where the marker has nothing to move: the backlog clears.
    fine(await markChat(ada, id, await atOf(ada, id, said)));
    expect(await stored(ada, said)).toBe('cleared');
  });

  it('a mention inside a closed thread stays counted until that thread is shown', async () => {
    const { g, ada, mia, stored, say, atOf, markChat, room } = w;
    const id = await room();
    const [root, other] = [await say(mia, id), await say(mia, id)];
    const inside = await say(mia, id, { parentId: root, mentions: [ada.personId] });
    const above = await say(mia, id, { mentions: [ada.personId] });
    const upTo = await atOf(ada, id, above);
    const insideAt = await atOf(ada, id, inside);
    fine(await markChat(ada, id, insideAt, root));
    expect([await stored(ada, inside), await stored(ada, above)]).toEqual(['cleared', 'open']);
    // The thread beside an unread conversation leaves the conversation unread.
    expect((await g.viewOf(ada, id))?.unread).toBeGreaterThan(0);

    const again = await say(mia, id, { parentId: root, mentions: [ada.personId] });
    fine(await markChat(ada, id, await atOf(ada, id, again)));
    expect([await stored(ada, again), await stored(ada, above)]).toEqual(['open', 'cleared']);
    fine(await markChat(ada, id, await atOf(ada, id, again), other));
    expect(await stored(ada, again)).toBe('open');
    for (const threadId of [again, randomUUID(), 'no-id']) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      expect((await markChat(ada, id, upTo, threadId)).code).toBe('NOT_FOUND');
    }
  });

  it('a mention of the same millisecond that the reading did not hold stays open', async () => {
    const { ada, mia, execute, stored, say, atOf, markChat, room } = w;
    const id = await room();
    const first = await say(mia, id);
    const upTo = await atOf(ada, id, first);
    const second = await say(mia, id, { mentions: [ada.personId] });
    await execute(
      `update public.records set data = jsonb_set(data, '{posted_at}',
         (select f.data -> 'posted_at' from public.records f where f.id = $1)) where id = $2`,
      [first, second],
    );
    fine(await markChat(ada, id, upTo));
    expect(await stored(ada, second)).toBe('open');
    fine(await markChat(ada, id, await atOf(ada, id, second)));
    expect(await stored(ada, second)).toBe('cleared');
  });

  it('staff without the business-wide task read find a read chat mention under Closed, and lose it with the conversation', async () => {
    const { g, mia, tess, entryOf, say, atOf, markChat, room } = w;
    const id = await room([mia, g.zed]);
    const said = await say(mia, id, { mentions: [g.zed.personId] });
    fine(await markChat(g.zed, id, await atOf(g.zed, id, said)));
    expect(await entryOf(g.zed, said)).toMatchObject({
      workState: 'cleared',
      counted: false,
      conversation: { conversationId: id },
    });
    fine(await g.as(tess, 'chat.change_members', { conversationId: id, remove: [g.zed.personId] }));
    expect(await entryOf(g.zed, said)).toBeUndefined();
    fine(await g.as(tess, 'chat.change_members', { conversationId: id, add: [g.zed.personId] }));
    expect(await entryOf(g.zed, said)).toBeUndefined();
  });

  it('a mention from before a re-join is closed by no mark, as it is shown by no read', async () => {
    const { g, mia, tess, stored, say, atOf, markChat, room } = w;
    const id = await room([mia, g.zed]);
    const said = await say(mia, id, { mentions: [g.zed.personId] });
    fine(await g.as(tess, 'chat.change_members', { conversationId: id, remove: [g.zed.personId] }));
    expect((await markChat(g.zed, id, new Date().toISOString())).code).toBe('NOT_FOUND');
    fine(await g.as(tess, 'chat.change_members', { conversationId: id, add: [g.zed.personId] }));
    const later = await say(mia, id);
    fine(await markChat(g.zed, id, await atOf(g.zed, id, later)));
    expect(await stored(g.zed, said)).toBe('open');
  });

  it('inbox.mark_read closes the caller’s own listed mentions and assignment, and nothing else', async () => {
    const { g, ada, mia, entryOf, stored, say, room, revisionOf, comment } = w;
    const id = await room([ada, mia, g.zed]);
    const { id: taskId } = await g.chat.harness.freshTask('assigned and mentioned');
    const chat = await say(mia, id, { mentions: [ada.personId, g.zed.personId] });
    const onTask = await comment(mia, taskId, { mentions: [ada.personId] });
    fine(
      await g.as(mia, 'task.assign', {
        recordId: taskId,
        expectedRevision: await revisionOf(taskId),
        fields: { assignee: ada.personId },
      }),
    );
    const listed = fine(await g.as(ada, 'inbox.read')).body['inbox'] as InboxEntry[];
    const mine = listed.filter((entry) => [id, taskId].includes(entry.subjectRecordId ?? ''));
    const zeds = await entryOf(g.zed, chat);
    // Arrives after the list was read: not named, so not closed.
    const unseen = await say(mia, id, { mentions: [ada.personId] });
    const itemIds = [...mine.map((entry) => entry.id), String(zeds?.id), randomUUID()];
    expect(mine).toHaveLength(3);
    expect((await g.asAgent('inbox.mark_read', { itemIds })).body['refused']).toBe(true);
    const marked = fine(await g.as(ada, 'inbox.mark_read', { itemIds }));
    expect(detailOf(marked)).toEqual({ closed: 3 });
    expect([await stored(ada, chat), await stored(ada, onTask)]).toEqual(['cleared', 'cleared']);
    expect([await stored(g.zed, chat), await stored(ada, unseen)]).toEqual(['open', 'open']);
    // Somebody else's entry and a made-up one, to the byte.
    const theirs = await g.as(ada, 'inbox.mark_read', { itemIds: [String(zeds?.id)] });
    const nobodys = await g.as(ada, 'inbox.mark_read', { itemIds: [randomUUID()] });
    expect([theirs.status, detailOf(theirs)]).toEqual([nobodys.status, detailOf(nobodys)]);
    expect(await stored(g.zed, chat)).toBe('open');
    // The assignment is news as well (#4070): its fact is the task itself.
    expect(await stored(ada, taskId)).toBe('cleared');
    for (const wrong of ['all', [1], ['no-id'], Array.from({ length: 501 }, () => randomUUID())]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      expect((await g.as(ada, 'inbox.mark_read', { itemIds: wrong })).code).toBe(
        'FIELD_VALUE_INVALID',
      );
    }
  });

  it('every open entry stays listed, however many, beside a closed one', async () => {
    const { g, ada, mia, execute, entryOf, say, atOf, markChat, room } = w;
    const id = await room();
    const closed = await say(mia, id, { mentions: [ada.personId] });
    fine(await markChat(ada, id, await atOf(ada, id, closed)));
    const { id: taskId } = await g.chat.harness.freshTask('more than a page');
    const raised = (await execute(
      `insert into public.inbox_items (business_id, id, recipient_person_id, subject_record_id,
         reason, fact_kind, fact_id, owed)
       select $1, gen_random_uuid(), $2, $3, 'mention', 'record', gen_random_uuid(), true
         from generate_series(1, 51) returning id`,
      [g.chat.harness.world.alpha, ada.personId, taskId],
    )) as { readonly id: string }[];
    const listed = fine(await g.as(ada, 'inbox.read')).body['inbox'] as InboxEntry[];
    const open = listed.filter((entry) => entry.workState === 'open').map((entry) => entry.id);
    expect(open).toEqual(expect.arrayContaining(raised.map((row) => row.id)));
    expect((await entryOf(ada, closed))?.workState).toBe('cleared');
  });
});
