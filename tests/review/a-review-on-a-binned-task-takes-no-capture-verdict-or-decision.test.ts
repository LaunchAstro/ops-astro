// SPDX-License-Identifier: AGPL-3.0-only
//
// #3822: a review whose task is in the trash is off the reviews list, and
// `review.open` refuses the task; so its capture, its recorded verdict, its
// decision and a decision on a change asked of it find no review either, and
// store nothing. Each holds the task before the review, so a bin under way is
// waited for and then seen. Once the task is restored, all four work as before.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { restoreBatch, trashSubtree } from '../../packages/core-records/src/index.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { c57World, type C57World } from './c57-world.ts';
import { ASTRA, openedOf, type Opened } from './c35-x-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('Reviews on a binned task: DATABASE_URL is unset.');

let w: C57World;
let opened: Opened;
let changeRequestId: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c57World('reviewbinned');
  const { clientPin } = await w.pins();
  changeRequestId = String(detailOf(await w.propose(w.ava, clientPin))['changeRequestId']);
  // The latest revision, its capture not yet asked.
  opened = openedOf(detailOf(await w.open(w.ava)));
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** The four writes, in an order that lets each apply once the task is back. */
const WRITES: Readonly<Record<string, () => Promise<CommandResult>>> = {
  'review.capture': async () => await w.capture(w.ava, opened.revisionId),
  'review.record_astra_review': async () =>
    await w.as(w.ben, {
      command: 'review.record_astra_review',
      operationId: randomUUID(),
      reviewId: opened.reviewId,
      digest: opened.digest,
      verdict: 'approve',
      review: ASTRA,
    }),
  'review.decide': async () =>
    await w.as(w.ben, {
      command: 'review.decide',
      operationId: randomUUID(),
      reviewId: opened.reviewId,
      digest: opened.digest,
      response: 'approve',
    }),
  'review.decide_change': async () => await w.decide(w.ava, changeRequestId, 'approve'),
};
const NAMES = Object.keys(WRITES);

const bin = async (tx: TenantQuery): Promise<string> => {
  const binned = await trashSubtree(tx, { rootId: w.taskA, actorId: w.ava.actorId });
  if (!('batchId' in binned)) throw new Error('the fixture could not bin the task');
  return binned.batchId;
};
const restore = async (batchId: string): Promise<void> => {
  await w.world.db.app.withBusiness(w.world.business, async (tx) => {
    await restoreBatch(tx, { batchId });
  });
};

/** What the four would write, as the administrator counts it. */
const written = async () => {
  const [row] = await w.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.review_captures where business_id = $1
               and revision_id = $2) as captures,
            (select count(*)::int from public.review_astra_reviews where business_id = $1) as verdicts,
            (select count(*)::int from public.review_decisions where business_id = $1) as decisions,
            (select count(*)::int from public.review_change_requests where business_id = $1
               and state <> 'proposed') as changes`,
    [w.world.business, opened.revisionId],
  );
  return row;
};
const NOTHING = { captures: 0, verdicts: 0, decisions: 0, changes: 0 };

describe.skipIf(serverUrl === undefined)('a review whose task is in the trash', () => {
  it.each(NAMES)('%s that meets a bin under way waits for it and finds no review', async (name) => {
    let batchId = '';
    const held = await hold(w.world.db.appUrl, w.world.business, async (tx) => {
      batchId = await bin(tx);
    });
    let writing: Promise<CommandResult> | undefined;
    try {
      writing = WRITES[name]?.();
      // Parked behind the bin, or already answered, which the assertion below then refuses.
      await Promise.race([writing, waitingOn(w.world.db.admin, 'transactionid', '')]);
    } finally {
      await held.letGo();
    }
    try {
      expect(codeOf((await writing) as CommandResult)).toBe('NOT_FOUND');
      expect(await written()).toStrictEqual(NOTHING);
    } finally {
      await restore(batchId);
    }
  });

  it('in the trash already, all four find no review and store nothing; restored, all four apply', async () => {
    const batchId = await w.world.db.app.withBusiness(w.world.business, bin);
    const refused: Record<string, string> = {};
    const applied: Record<string, string> = {};
    for (const name of NAMES) {
      // oxlint-disable-next-line no-await-in-loop -- one write after another
      refused[name] = codeOf((await WRITES[name]?.()) as CommandResult);
    }
    const stored = await written();
    await restore(batchId);
    for (const name of NAMES) {
      // oxlint-disable-next-line no-await-in-loop -- one write after another
      applied[name] = codeOf((await WRITES[name]?.()) as CommandResult);
    }
    expect(refused).toStrictEqual(Object.fromEntries(NAMES.map((name) => [name, 'NOT_FOUND'])));
    expect(stored).toStrictEqual(NOTHING);
    expect(applied).toStrictEqual(Object.fromEntries(NAMES.map((name) => [name, 'not-a-refusal'])));
    expect(await written()).toStrictEqual({ captures: 2, verdicts: 1, decisions: 1, changes: 1 });
  });
});
