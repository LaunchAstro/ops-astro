// SPDX-License-Identifier: AGPL-3.0-only
//
// #4070: an assignment is told once and is done with when its task is opened.
// It is still withdrawn when the task goes to somebody else first, naming the
// person who holds it already tells them nothing, and nobody closes another's.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InboxEntry } from '../../packages/core-wire/src/index.ts';
import type { Caller } from '../acceptance/cast.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { detailOf } from './c71-g-world.ts';
import { createReadMentionWorld, fine, type ReadMentionWorld } from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('An assignment on the bell', () => {
  let w: ReadMentionWorld;

  const assign = async (taskId: string, to: Caller | null): Promise<void> => {
    fine(
      await w.g.as(w.mia, 'task.assign', {
        recordId: taskId,
        expectedRevision: await w.revisionOf(taskId),
        fields: { assignee: to === null ? null : to.personId },
      }),
    );
  };
  const task = async (title: string, to: Caller): Promise<string> => {
    const { id } = await w.g.chat.harness.freshTask(title);
    await assign(id, to);
    return id;
  };
  /** Every assignment of this task ever raised for the person, by its state, the oldest first. */
  const states = async (who: Caller, taskId: string): Promise<readonly string[]> =>
    (
      (await w.execute(
        `select work_state from public.inbox_items
          where recipient_person_id = $1 and subject_record_id = $2 and reason = 'assignment'
          order by raised_at, id`,
        [who.personId, taskId],
      )) as { readonly work_state: string }[]
    ).map((row) => row.work_state);
  const listed = async (who: Caller, taskId: string): Promise<InboxEntry | undefined> =>
    (fine(await w.g.as(who, 'inbox.read')).body['inbox'] as InboxEntry[]).find(
      (entry) => entry.subjectRecordId === taskId && entry.reason === 'assignment',
    );

  beforeAll(async () => {
    w = await createReadMentionWorld('openedtask');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('closes as cleared by its reader once they open the task, and a mention there does not', async () => {
    const { g, ada, mia, comment, stored, owed } = w;
    const id = await task('opened', ada);
    const said = await comment(mia, id, { mentions: [ada.personId] });
    const before = await owed(ada);
    fine(await g.as(ada, 'task.mark_read', { recordId: id }));
    expect(await listed(ada, id)).toMatchObject({
      workState: 'cleared',
      counted: false,
      closedByPersonId: ada.personId,
      seenAt: expect.any(String),
    });
    expect(await owed(ada)).toBe(before - 1);
    expect(await stored(ada, said)).toBe('open');
  });

  it('is withdrawn when the task goes to somebody else, and told anew when it comes back', async () => {
    const { g, ada } = w;
    const id = await task('given away', ada);
    await assign(id, null);
    expect(await states(ada, id)).toEqual(['withdrawn']);
    await assign(id, ada);
    fine(await g.as(ada, 'task.mark_read', { recordId: id }));
    await assign(id, null);
    await assign(id, ada);
    expect(await states(ada, id)).toEqual(['withdrawn', 'cleared', 'open']);
  });

  it('is not raised again by naming the person it is assigned to already', async () => {
    const { g, ada } = w;
    const id = await task('named twice', ada);
    fine(await g.as(ada, 'task.mark_read', { recordId: id }));
    await assign(id, ada);
    expect(await states(ada, id)).toEqual(['cleared']);
  });

  it('is closed by nobody else, and by no agent', async () => {
    const { g, ada, mia } = w;
    const id = await task('not theirs', ada);
    fine(await g.as(mia, 'task.mark_read', { recordId: id }));
    expect((await g.asAgent('task.mark_read', { recordId: id })).body['refused']).toBe(true);
    expect((await g.as(g.zed, 'task.mark_read', { recordId: id })).code).toBe('NOT_FOUND');
    const itemIds = [(await listed(ada, id))?.id];
    expect(detailOf(fine(await g.as(mia, 'inbox.mark_read', { itemIds })))).toEqual({ closed: 0 });
    expect(await states(ada, id)).toEqual(['open']);
    expect(detailOf(fine(await g.as(ada, 'inbox.mark_read', { itemIds })))).toEqual({ closed: 1 });
    expect(await states(ada, id)).toEqual(['cleared']);
  });
});
