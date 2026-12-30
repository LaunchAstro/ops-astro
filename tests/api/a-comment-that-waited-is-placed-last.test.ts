// SPDX-License-Identifier: AGPL-3.0-only
//
// #4055: a task comment's time is read under the task's lock, so the order of
// times is the order of writes, whoever pressed first.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { detailOf } from './c71-g-world.ts';
import { createReadMentionWorld, fine, type ReadMentionWorld } from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, the ticket's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('Two writers on one task', () => {
  let w: ReadMentionWorld;

  beforeAll(async () => {
    w = await createReadMentionWorld('twowriters');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('a comment that waited for the task’s lock is placed after the one that held it', async () => {
    const { g, ada, mia, execute, stored, revisionOf, postedAt } = w;
    const { world } = g.chat.harness;
    const { id } = await g.chat.harness.freshTask('two writers');
    const revision = await revisionOf(id);
    const holder = await hold(world.db.appUrl, world.alpha, async (tx) => {
      await tx.query('select 1 from public.records where id = $1 for update', [id]);
    });
    // Mia's transaction begins now and waits; what Ada reads is stamped later.
    const waited = g.as(mia, 'task.comment', {
      recordId: id,
      expectedRevision: revision,
      body: 'waited',
      audience: 'internal',
      mentions: [ada.personId],
    });
    let read = '';
    try {
      await waitingOn(world.db.admin, 'transactionid', 'records');
      const [row] = (await execute(
        `insert into public.records (business_id, id, record_type_id, data)
         select t.business_id, gen_random_uuid(), t.id, jsonb_build_object('task', $2::text,
                'author', $3::text, 'comment_type', 'note', 'audience', 'internal', 'body', 'first',
                'source', 'api', 'posted_at',
                to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MSZ'))
           from public.record_types t where t.business_id = $1 and t.key = 'task_comment'
         returning id`,
        [world.alpha, id, ada.actorId],
      )) as { readonly id: string }[];
      read = String(row?.id);
    } finally {
      await holder.letGo();
    }
    const late = String(detailOf(fine(await waited))['commentId']);
    const upTo = await postedAt(id, read);
    expect(Date.parse(await postedAt(id, late))).toBeGreaterThan(Date.parse(upTo));
    fine(await g.as(ada, 'task.mark_read', { recordId: id, upTo }));
    expect(await stored(ada, late)).toBe('open');
  });
});
