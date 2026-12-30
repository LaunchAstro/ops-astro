// SPDX-License-Identifier: AGPL-3.0-only
//
// #4058, over the real HTTP routes: `task.unread` lists the tasks a member of
// staff is part of where a message they have not seen waits, and their own
// `task.mark_read` alone takes one away. Ada makes the tasks and writes; Mia
// reads the business's tasks; Zed is staff who reads what he is given.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommandName, UnreadTaskView } from '../../packages/core-wire/src/index.ts';
import { writeBusinessSetting } from '../../packages/core-records/src/index.ts';
import { shareRecord } from '../../packages/core-records/src/authority/shares.ts';
import type { Caller } from '../acceptance/cast.ts';
import { enrolExternal, type Answer } from '../acceptance/world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  createReadMentionWorld,
  fine,
  grantOn,
  type ReadMentionWorld,
} from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Unseen messages in tasks', () => {
  let w: ReadMentionWorld;

  const listed = async (who: Caller): Promise<readonly UnreadTaskView[]> =>
    fine(await w.g.as(who, 'task.unread')).body['unreadTasks'] as UnreadTaskView[];
  /** What waits for `who` on this task, or undefined where it is not listed. */
  const waits = async (
    who: Caller,
    id: string,
  ): Promise<{ readonly unread: number; readonly mentions: number } | undefined> => {
    const row = (await listed(who)).find((task) => task.recordId === id);
    return row === undefined ? undefined : { unread: row.unread, mentions: row.mentions };
  };
  const task = async (): Promise<string> =>
    (await w.g.chat.harness.freshTask(`unseen ${randomUUID().slice(0, 8)}`)).id;
  const write = async (who: Caller, id: string, name: CommandName, body: object): Promise<Answer> =>
    fine(
      await w.g.as(who, name, { recordId: id, expectedRevision: await w.revisionOf(id), ...body }),
    );
  const assign = async (id: string, who: Caller): Promise<Answer> =>
    await write(w.ada, id, 'task.assign', { fields: { assignee: who.personId } });
  const mark = async (who: Caller, id: string, upTo: string, more: object = {}): Promise<Answer> =>
    await w.g.as(who, 'task.mark_read', { recordId: id, upTo, ...more });
  /** Every marker stored on this task, by person. */
  const marks = async (id: string): Promise<readonly object[]> =>
    await w.execute(
      `select person_id, internal_read_at::text, client_read_at::text
         from public.task_read_marks where task_id = $1 order by person_id`,
      [id],
    );

  beforeAll(async () => {
    w = await createReadMentionWorld('taskunread');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('shows a message to whoever made, is given, wrote in or was mentioned in the task, and to nobody else', async () => {
    const { ada, mia, comment } = w;
    const [made, given, wrote, named, none] = [
      await task(),
      await task(),
      await task(),
      await task(),
      await task(),
    ];
    await comment(mia, made);
    expect(await waits(ada, made)).toEqual({ unread: 1, mentions: 0 });

    await comment(ada, given);
    expect(await waits(mia, given)).toBeUndefined();
    await assign(given, mia);
    expect(await waits(mia, given)).toEqual({ unread: 1, mentions: 0 });

    await comment(mia, wrote);
    expect(await waits(mia, wrote)).toBeUndefined();
    await comment(ada, wrote);
    expect(await waits(mia, wrote)).toEqual({ unread: 1, mentions: 0 });

    await comment(ada, named, { mentions: [mia.personId] });
    await comment(ada, named);
    expect(await waits(mia, named)).toEqual({ unread: 2, mentions: 1 });

    // Mia may read it as she may every task, and has no part in it.
    await comment(ada, none);
    expect(await waits(mia, none)).toBeUndefined();
  });

  it('does the same on a subtask, and names it alone', async () => {
    const { ada, mia, comment } = w;
    const [parent, child] = [await task(), await task()];
    await write(ada, child, 'task.reparent', { parentId: parent });
    await comment(mia, child);
    expect(await waits(ada, child)).toEqual({ unread: 1, mentions: 0 });
    expect(await waits(ada, parent)).toBeUndefined();
  });

  it('lists the newest first, each by its key, title and first unseen message', async () => {
    const { ada, mia, comment } = w;
    const [older, newer] = [await task(), await task()];
    const first = await comment(mia, older);
    await comment(mia, newer);
    const seen = (await listed(ada)).filter((row) => [older, newer].includes(row.recordId));
    expect(seen.map((row) => row.recordId)).toEqual([newer, older]);
    await comment(mia, older);
    const now = (await listed(ada)).filter((row) => [older, newer].includes(row.recordId));
    expect(now.map((row) => row.recordId)).toEqual([older, newer]);
    expect(now[0]).toMatchObject({ unread: 2, firstMessageId: first });
    expect(now[0]?.title).toMatch(/^unseen /u);
    expect(now[0]?.key).not.toBe('');
  });

  it('leaves the list once its messages were shown, in the audience shown, and never before', async () => {
    const { g, ada, mia, comment, postedAt } = w;
    const id = await task();
    const note = await comment(mia, id);
    await comment(mia, id, { audience: 'client', commentType: 'client' });
    const last = await comment(mia, id, { mentions: [ada.personId] });
    fine(await g.as(ada, 'task.read', { recordId: id }));
    expect(await waits(ada, id)).toEqual({ unread: 3, mentions: 1 });
    fine(await mark(ada, id, await postedAt(id, note), { audience: 'internal' }));
    expect(await waits(ada, id)).toEqual({ unread: 2, mentions: 1 });
    fine(await mark(ada, id, await postedAt(id, last), { audience: 'internal' }));
    expect(await waits(ada, id)).toEqual({ unread: 1, mentions: 0 });
    fine(await mark(ada, id, await postedAt(id, last)));
    expect(await waits(ada, id)).toBeUndefined();
  });

  it('never moves a marker back, nor past what stood when it moved', async () => {
    const { ada, mia, comment, postedAt } = w;
    const id = await task();
    const early = await postedAt(id, await comment(mia, id));
    const late = await postedAt(id, await comment(mia, id));
    fine(await mark(ada, id, late));
    const held = await marks(id);
    fine(await mark(ada, id, early));
    expect(await marks(id)).toEqual(held);
    // A time not yet come covers what stands now, and nothing written after it.
    fine(await mark(ada, id, '2999-01-01T00:00:00.000Z'));
    expect(await marks(id)).toEqual(held);
    await comment(mia, id);
    expect(await waits(ada, id)).toEqual({ unread: 1, mentions: 0 });
  });

  it('keeps a message unseen that is written in the very millisecond already marked', async () => {
    const { ada, mia, comment, postedAt, execute } = w;
    const id = await task();
    const shown = await comment(mia, id);
    // The next writer's clock reads no later than the message already shown.
    await execute(
      `update public.records set data = data || jsonb_build_object('posted_at', $2::text)
        where id = $1`,
      [shown, new Date(Date.now() + 60_000).toISOString()],
    );
    const upTo = await postedAt(id, shown);
    fine(await mark(ada, id, upTo));
    const next = await comment(mia, id);
    expect(Date.parse(await postedAt(id, next))).toBeGreaterThan(Date.parse(upTo));
    expect(await waits(ada, id)).toEqual({ unread: 1, mentions: 0 });
  });

  it('moves its own person’s marker alone, and refuses the rest without telling whether the task exists', async () => {
    const { g, ada, mia, comment, postedAt } = w;
    const { world } = g.chat.harness;
    const id = await task();
    const upTo = await postedAt(id, await comment(mia, id));
    const unknown = await mark(g.zed, randomUUID(), upTo);
    expect(unknown.code).toBe('NOT_FOUND');
    const refused = [
      await mark(g.zed, id, upTo),
      await g.as(world.bea, 'task.mark_read', { recordId: id, upTo }, 'bravo'),
    ];
    for (const answer of refused) {
      expect([answer.status, answer.body['code'], answer.body['fixes']]).toEqual([
        unknown.status,
        unknown.body['code'],
        unknown.body['fixes'],
      ]);
    }
    expect((await g.asAgent('task.mark_read', { recordId: id, upTo })).body['refused']).toBe(true);
    expect((await g.asAgent('task.unread', {})).body['refused']).toBe(true);
    expect(await marks(id)).toEqual([]);
    // One who reads it and has no part in it moves their own, and Ada's waits on.
    fine(await mark(mia, id, upTo));
    expect(await marks(id)).toMatchObject([{ person_id: mia.personId }]);
    expect(await waits(ada, id)).toEqual({ unread: 1, mentions: 0 });
  });

  it('answers staff alone: a client’s person who reads the task is told of nothing', async () => {
    const { g, ada, mia, comment } = w;
    const { world } = g.chat.harness;
    const id = await task();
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
    await comment(mia, id, { audience: 'client', commentType: 'client' });
    fine(await g.as(ext, 'task.read', { recordId: id }));
    const answer = await g.as(ext, 'task.unread');
    expect(answer.code).toBe('NOT_FOUND');
    expect(answer.text).not.toContain(id);
  });

  it('shows neither task, title nor count once access is lost, nor for a task in the trash', async () => {
    const { g, ada, comment, revisionOf } = w;
    const id = await task();
    const grants = await grantOn(w, g.zed, id);
    await comment(g.zed, id);
    await comment(ada, id, { mentions: [g.zed.personId] });
    expect(await waits(g.zed, id)).toEqual({ unread: 1, mentions: 1 });
    for (const grantId of grants) {
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time
      fine(await g.as(ada, 'access.revoke', { grantId }));
    }
    const after = await g.as(g.zed, 'task.unread');
    expect(after.text).not.toContain(id);
    expect(after.text).not.toContain('unseen ');

    const binned = await task();
    await comment(w.mia, binned);
    expect(await waits(ada, binned)).toEqual({ unread: 1, mentions: 0 });
    fine(
      await g.as(ada, 'task.trash', {
        recordId: binned,
        expectedRevision: await revisionOf(binned),
      }),
    );
    expect(await waits(ada, binned)).toBeUndefined();
  });

  it('counts nothing written before it arrived, until a marker says otherwise', async () => {
    const { ada, mia, comment, execute } = w;
    const { alpha } = w.g.chat.harness.world;
    const id = await task();
    const old = await comment(mia, id);
    await execute(
      `update public.records set data = data || jsonb_build_object('posted_at', to_char(
         (select task_unread_since from public.businesses where id = $2) - interval '1 day',
         'YYYY-MM-DD"T"HH24:MI:SS.MSOF":00"')) where id = $1`,
      [old, alpha],
    );
    expect(await waits(ada, id)).toBeUndefined();
    await comment(mia, id);
    expect(await waits(ada, id)).toEqual({ unread: 1, mentions: 0 });
  });

  it('two tabs marking at once leave one marker, at the later', async () => {
    const { ada, mia, comment, postedAt } = w;
    const id = await task();
    const early = await postedAt(id, await comment(mia, id));
    const late = await postedAt(id, await comment(mia, id));
    const answers = await Promise.all([late, early, late].map((at) => mark(ada, id, at)));
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(await marks(id)).toHaveLength(1);
    expect(await waits(ada, id)).toBeUndefined();
  });

  it('a purged task takes its markers with it', async () => {
    const { g, ada, mia, comment, postedAt, revisionOf, execute } = w;
    const id = await task();
    fine(await mark(ada, id, await postedAt(id, await comment(mia, id))));
    expect(await marks(id)).toHaveLength(1);
    const { alpha, db } = g.chat.harness.world;
    const setting = { key: 'retention_window_days', value: 0 };
    const owningOperation = 'settings.set_retention_window';
    const written = await db.app.withBusiness(alpha, (tx) =>
      writeBusinessSetting(tx, { ...setting, owningOperation }),
    );
    expect(written).not.toHaveProperty('refused');
    const expectedRevision = await revisionOf(id);
    fine(await g.as(ada, 'task.trash', { recordId: id, expectedRevision }));
    await execute(
      `update public.records set deleted_at = now() - interval '1 hour' where id = $1`,
      [id],
    );
    const purged = fine(await g.as(ada, 'task.purge')).body['detail'];
    expect(purged).toMatchObject({ purgedIds: expect.arrayContaining([id]) as unknown });
    expect(await marks(id)).toEqual([]);
  });
});
