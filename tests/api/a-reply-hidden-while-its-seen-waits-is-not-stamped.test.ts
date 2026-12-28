// SPDX-License-Identifier: AGPL-3.0-only
//
// #4056: `inbox.seen` on a reply waits for another writer of that entry. The
// reader stops being staff while it waits, and still reads the task as its
// client does. The reply is no longer theirs to see, so nothing is closed and
// nothing stamped. With their standing unchanged, the same wait ends in both.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enrolCaller, type Caller } from '../acceptance/cast.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import {
  createReadMentionWorld,
  fine,
  grantOn,
  type ReadMentionWorld,
} from './read-mention-world.ts';

// eslint-disable-next-line max-lines-per-function -- one world, one wait and its control
describe.skipIf(databaseUrlFromEnvironment() === undefined)('A reply opened while it waits', () => {
  let w: ReadMentionWorld;

  /** Staff by membership alone, reading one task; and the entry of a reply to them there. */
  const told = async (name: string) => {
    const { g, mia, comment, entryOf } = w;
    const { db, alpha } = g.chat.harness.world;
    const none = { membership: true, actions: [], collections: [] };
    const reader = await enrolCaller(db, alpha, 'alpha', name, none);
    const { id } = await g.chat.harness.freshTask(`opened by ${name}`);
    await grantOn(w, reader, id);
    const said = await comment(mia, id, { parentId: await comment(reader, id) });
    const itemId = (await entryOf(reader, said))?.id;
    if (itemId === undefined) throw new Error('the reply told nobody');
    return { reader, taskId: id, said, itemId };
  };

  /** Open the entry behind a writer that holds it, and do `meanwhile` once it waits. */
  const openBehind = async (reader: Caller, itemId: string, meanwhile: () => Promise<unknown>) => {
    const { world } = w.g.chat.harness;
    const other = await hold(world.db.appUrl, world.alpha, async (tx) => {
      await tx.query(
        'select 1 from public.inbox_items where business_id = $1 and id = $2 for update',
        [tx.businessId, itemId],
      );
    });
    const opening = w.g.as(reader, 'inbox.seen', { itemId });
    try {
      await waitingOn(world.db.admin, 'transactionid', 'update public.inbox_items');
      await meanwhile();
    } finally {
      await other.letGo();
    }
    return await opening;
  };

  const stamps = async (itemId: string): Promise<number> =>
    (await w.execute('select 1 from public.inbox_attention where item_id = $1', [itemId])).length;

  beforeAll(async () => {
    w = await createReadMentionWorld('hiddenreply');
  }, 180_000);
  afterAll(async () => {
    await w?.g.chat.harness.close();
  });

  it('stays open and unstamped once its reader is no longer staff', async () => {
    const { reader, taskId, said, itemId } = await told('lee');
    const answer = await openBehind(reader, itemId, async () => {
      await w.execute(
        'update public.memberships set active = false, ended_at = now() where person_id = $1',
        [reader.personId],
      );
    });
    // The task itself is still theirs to read, so only the reply's own rule can refuse.
    fine(await w.g.as(reader, 'task.read', { recordId: taskId }));
    expect(answer.code).toBe('NOT_FOUND');
    expect(await w.stored(reader, said)).toBe('open');
    expect(await stamps(itemId)).toBe(0);
  });

  it('closes and is stamped after the same wait while they are', async () => {
    const { reader, said, itemId } = await told('noa');
    fine(await openBehind(reader, itemId, async () => await Promise.resolve()));
    expect(await w.stored(reader, said)).toBe('cleared');
    expect(await stamps(itemId)).toBe(1);
  });
});
