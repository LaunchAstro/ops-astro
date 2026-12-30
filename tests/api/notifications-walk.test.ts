// SPDX-License-Identifier: AGPL-3.0-only
//
// The walk for #4047: two made-up people, Ada (told) and Mia (writes), and every
// way a person should hear of something, over the real HTTP routes. Each line is
// one wanted behaviour.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InboxEntry } from '../../packages/core-wire/src/index.ts';
import type { Caller } from '../acceptance/cast.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, detailOf, type GroupWorld } from './c71-g-world.ts';
import { fine } from './read-mention-world.ts';

const PLACES = ['channel', 'group chat', 'direct message', 'task', 'subtask'] as const;
type Place = (typeof PLACES)[number];

// eslint-disable-next-line max-lines-per-function -- one world, one walk
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Notifications walk', () => {
  let g: GroupWorld;
  let ada: Caller;
  let mia: Caller;
  const where = new Map<Place, string>();

  const inbox = async (who: Caller): Promise<readonly InboxEntry[]> =>
    fine(await g.as(who, 'inbox.read')).body['inbox'] as InboxEntry[];
  const owed = async (who: Caller): Promise<number> =>
    Number(fine(await g.as(who, 'inbox.count')).body['owed']);
  const revisionOf = async (id: string): Promise<number> => {
    const rows = await g.chat.harness.world.db.admin.execute<{ readonly revision: string }>(
      'select revision::text as revision from public.records where id = $1',
      [id],
    );
    return Number(rows[0]?.revision);
  };
  /** One message by `who` at `place`; its id. */
  const write = async (
    who: Caller,
    place: Place,
    more: { readonly mentions?: readonly Caller['personId'][]; readonly parentId?: string } = {},
  ): Promise<string> => {
    const id = String(where.get(place));
    const body = `walk ${randomUUID()}`;
    if (place === 'direct message') {
      const teammateId = who === ada ? mia.personId : ada.personId;
      return String(
        detailOf(fine(await g.as(who, 'chat.send_direct', { teammateId, body, ...more })))[
          'commentId'
        ],
      );
    }
    const answer =
      place === 'task' || place === 'subtask'
        ? await g.as(who, 'task.comment', {
            recordId: id,
            expectedRevision: await revisionOf(id),
            body,
            audience: 'internal',
            ...more,
          })
        : await g.as(who, 'chat.send_group', { conversationId: id, body, ...more });
    return String(detailOf(fine(answer))['commentId']);
  };
  /** Ada's items about one message. */
  const about = async (commentId: string): Promise<readonly InboxEntry[]> =>
    (await inbox(ada)).filter((item) => item.factId === commentId);

  beforeAll(async () => {
    g = await createGroupWorld('notifywalk');
    ({ ada, mia } = g.chat.harness.world);
    await g.chat.harness.world.db.app.withBusiness(g.chat.harness.world.alpha, async (tx) => {
      for (const who of [ada, mia]) {
        for (const action of ['read', 'write', 'comment', 'assign'] as const) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction
          await grantTo(tx, who as unknown as Member, action);
        }
      }
    });
    where.set('group chat', g.conversationId);
    const channel = fine(
      await g.as(ada, 'chat.start_group', {
        name: `walk-${randomUUID().slice(0, 8)}`,
        members: [],
        open: true,
      }),
    );
    where.set('channel', String(detailOf(channel)['conversationId']));
    fine(await g.as(mia, 'chat.join', { conversationId: where.get('channel') }));
    const direct = fine(
      await g.as(mia, 'chat.send_direct', { teammateId: ada.personId, body: 'hello' }),
    );
    where.set('direct message', String(detailOf(direct)['conversationId']));
    const task = await g.chat.harness.freshTask('walk task');
    where.set('task', task.id);
    const sub = await g.chat.harness.freshTask('walk subtask');
    fine(
      await g.as(ada, 'task.reparent', {
        recordId: sub.id,
        expectedRevision: sub.revision,
        parentId: task.id,
      }),
    );
    where.set('subtask', sub.id);
  }, 180_000);

  afterAll(async () => {
    await g?.chat.harness.close();
  });

  it.each(PLACES)('1 a mention in a %s gives one item', async (place) => {
    const id = await write(mia, place, { mentions: [ada.personId] });
    expect((await about(id)).map((item) => item.reason)).toEqual(['mention']);
  });

  it.each(PLACES)('2a a reply under a message you wrote in a %s gives one item', async (place) => {
    const root = await write(ada, place);
    const id = await write(mia, place, { parentId: root });
    expect((await about(id)).map((item) => item.reason)).toEqual(['reply']);
  });

  it.each(PLACES)(
    '2b a reply in a thread you have written in, in a %s, gives one item',
    async (place) => {
      const root = await write(mia, place);
      await write(ada, place, { parentId: root });
      const id = await write(mia, place, { parentId: root });
      expect((await about(id)).map((item) => item.reason)).toEqual(['reply']);
    },
  );

  it.each(PLACES)(
    '2c a mention inside a reply in a %s gives one item, the mention',
    async (place) => {
      const root = await write(ada, place);
      const id = await write(mia, place, { parentId: root, mentions: [ada.personId] });
      expect((await about(id)).map((item) => item.reason)).toEqual(['mention']);
    },
  );

  it.each(['task', 'subtask'] as const)(
    '3 an assignment of a %s gives one item, until the task is opened',
    async (place) => {
      const recordId = String(where.get(place));
      fine(
        await g.as(mia, 'task.assign', {
          recordId,
          expectedRevision: await revisionOf(recordId),
          fields: { assignee: ada.personId },
        }),
      );
      const items = (await inbox(ada)).filter(
        (item) => item.reason === 'assignment' && item.subjectRecordId === recordId,
      );
      expect(items).toHaveLength(1);
      // Opening the task is what an assignment asks (#4070).
      const before = await owed(ada);
      fine(await g.as(ada, 'task.mark_read', { recordId }));
      expect(await owed(ada)).toBe(before - 1);
    },
  );

  it.each(PLACES)(
    '4 a plain message in a %s gives no item, and your own mention of you none',
    async (place) => {
      const before = (await inbox(ada)).length;
      await write(mia, place);
      await write(ada, place, { mentions: [ada.personId] });
      expect((await inbox(ada)).length).toBe(before);
    },
  );

  it.each(['channel', 'group chat', 'direct message'] as const)(
    '5 unread in a %s counts, and goes to zero once read',
    async (place) => {
      const id = String(where.get(place));
      const last = await write(mia, place, { mentions: [ada.personId] });
      expect((await g.viewOf(ada, id))?.unread).toBeGreaterThan(0);
      const messages = fine(await g.as(ada, 'chat.messages', { conversationId: id })).body[
        'messages'
      ] as { readonly id: string; readonly at: string }[];
      const upTo = messages.find((message) => message.id === last)?.at;
      fine(await g.as(ada, 'chat.mark_read', { conversationId: id, upTo }));
      expect((await g.viewOf(ada, id))?.unread).toBe(0);
      // A mention seen in its conversation no longer counts (#4055).
      expect((await about(last)).filter((item) => item.counted)).toEqual([]);
    },
  );

  it.each(['task', 'subtask'] as const)(
    '5b a mention in a %s stops counting once its messages were shown',
    async (place) => {
      const recordId = String(where.get(place));
      const last = await write(mia, place, { mentions: [ada.personId] });
      const before = await owed(ada);
      const task = fine(await g.as(ada, 'task.read', { recordId })).body['task'] as {
        readonly comments: readonly { readonly id: string; readonly posted_at: string }[];
      };
      const upTo = task.comments.find((message) => message.id === last)?.posted_at;
      fine(await g.as(ada, 'task.mark_read', { recordId, upTo }));
      expect((await about(last)).filter((item) => item.counted)).toEqual([]);
      expect(await owed(ada)).toBeLessThan(before);
    },
  );

  it.each(['task', 'subtask'] as const)(
    '5c a plain message in a %s you are part of waits there, and not on the bell, till it was shown',
    async (place) => {
      const recordId = String(where.get(place));
      const waits = async (): Promise<number> =>
        (
          fine(await g.as(ada, 'task.unread')).body['unreadTasks'] as {
            readonly recordId: string;
            readonly unread: number;
          }[]
        ).find((task) => task.recordId === recordId)?.unread ?? 0;
      const [bell, before] = [await owed(ada), await waits()];
      const last = await write(mia, place);
      expect(await waits()).toBe(before + 1);
      expect(await owed(ada)).toBe(bell);
      const task = fine(await g.as(ada, 'task.read', { recordId })).body['task'] as {
        readonly comments: readonly { readonly id: string; readonly posted_at: string }[];
      };
      const upTo = task.comments.find((message) => message.id === last)?.posted_at;
      fine(await g.as(ada, 'task.mark_read', { recordId, upTo }));
      expect(await waits()).toBe(0);
    },
  );

  it('6 a mention marked seen no longer counts on the bell', async () => {
    const id = await write(mia, 'task', { mentions: [ada.personId] });
    const [item] = await about(id);
    const before = await owed(ada);
    fine(await g.as(ada, 'inbox.seen', { itemId: item?.id }));
    expect(await owed(ada)).toBe(before - 1);
  });
});
