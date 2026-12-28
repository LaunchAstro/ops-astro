// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: review.record_run_review finds no review while its task is in the trash, a bin under way included, and stores nothing; once the task is restored the same lease records its verdict.
//
// #3822: an agent holding a live `astra_review` lease records no verdict on a
// review whose task is in the trash: `review.record_run_review` finds no review
// there, a bin under way included, and stores nothing. Restored, the same lease
// records its verdict as before.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { restoreBatch, trashSubtree } from '../../packages/core-records/src/index.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { codeOf } from '../commands/agent-fixture.ts';
import { c35World, type C35World } from './c35-world.ts';
import { pickUpForVerdict, verdictBody, type VerdictPickup } from './verdict-lease.ts';

const noDatabase = databaseUrlFromEnvironment() === undefined;
const it = noDatabase ? vitestIt.skip : vitestIt;

let w: C35World;
let at: VerdictPickup;

beforeAll(async () => {
  if (noDatabase) return;
  w = await c35World('verdictbinned');
  at = await pickUpForVerdict(w, 'A verdict on a binned task');
}, 120_000);
afterAll(async () => await w?.world.drop());

const record = async (): Promise<string> =>
  codeOf(await w.world.asAgent({ operationId: randomUUID(), ...verdictBody(at) }, at.credential));

const verdicts = async (): Promise<number | undefined> =>
  (
    await w.world.db.admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from public.review_astra_reviews
        where business_id = $1 and revision_id = $2`,
      [w.world.business, at.revisionId],
    )
  )[0]?.n;

it('meets a bin under way, then finds the task in the trash, and stores nothing; restored, it lands', async () => {
  let batchId = '';
  const bin = await hold(w.world.db.appUrl, w.world.business, async (tx: TenantQuery) => {
    const binned = await trashSubtree(tx, { rootId: at.taskId, actorId: w.ava.actorId });
    if (!('batchId' in binned)) throw new Error('the fixture could not bin the task');
    ({ batchId } = binned);
  });
  let racing: Promise<string> | undefined;
  try {
    racing = record();
    // Parked behind the bin, or already answered, which the assertion below then refuses.
    await Promise.race([racing, waitingOn(w.world.db.admin, 'transactionid', '')]);
  } finally {
    await bin.letGo();
  }
  const met = await racing;
  const after = await record();
  const stored = await verdicts();
  await w.world.db.app.withBusiness(w.world.business, async (tx) => {
    await restoreBatch(tx, { batchId });
  });
  expect({ met, after, stored }).toStrictEqual({
    met: 'NOT_FOUND',
    after: 'NOT_FOUND',
    stored: 0,
  });
  expect(await record()).toBe('not-a-refusal');
  expect(await verdicts()).toBe(1);
});
