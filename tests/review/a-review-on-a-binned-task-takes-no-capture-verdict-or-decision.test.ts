// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: review.capture, review.record_astra_review, review.decide, review.propose_change and review.decide_change find no review while its task is in the trash, for a person and an agent, a bin under way included, and store nothing; a bin that comes second waits; once the task is restored all of them apply.
//
// #3822: a review whose task is in the trash is off the reviews list, and
// `review.open` refuses the task; so its capture, its recorded verdict, its
// decision, a change asked of it and a decision on one find no review either,
// and store nothing. Each holds the task before the review, so a bin under way
// is waited for and then seen, and a bin that comes second waits for the write.
// Once the task is restored, all of them work as before.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mintDelegation } from '../../packages/core-records/src/authority/delegations.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { restoreBatch, trashSubtree } from '../../packages/core-records/src/index.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, revokedOrBehindWriter, waitingOn } from '../support/lock-waits.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { c57World, type C57World } from './c57-world.ts';
import { ASTRA, openedOf, type Opened } from './c35-x-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('Reviews on a binned task: DATABASE_URL is unset.');

let w: C57World;
let opened: Opened;
let changeRequestId: string;
let unfiledPin: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c57World('reviewbinned');
  const { clientPin } = await w.pins();
  changeRequestId = String(detailOf(await w.propose(w.ava, clientPin))['changeRequestId']);
  unfiledPin = (await w.pins()).clientPin;
  // The latest revision, its capture not yet asked.
  opened = openedOf(detailOf(await w.open(w.ava)));
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** The writes, in an order that lets each apply once the task is back. */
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
  'review.propose_change': async () => await w.propose(w.ava, unfiledPin),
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

/** What they would write, as the administrator counts it. */
const written = async () => {
  const [row] = await w.world.db.admin.execute<Record<string, number>>(
    `select (select count(*)::int from public.review_captures where business_id = $1
               and revision_id = $2) as captures,
            (select count(*)::int from public.review_astra_reviews where business_id = $1) as verdicts,
            (select count(*)::int from public.review_decisions where business_id = $1) as decisions,
            (select count(*)::int from public.review_change_requests where business_id = $1
               and id <> $3) as filed,
            (select count(*)::int from public.review_change_requests where business_id = $1
               and state <> 'proposed') as changes`,
    [w.world.business, opened.revisionId, changeRequestId],
  );
  return row;
};
const NOTHING = { captures: 0, verdicts: 0, decisions: 0, filed: 0, changes: 0 };

describe.skipIf(serverUrl === undefined)('an agent and a review whose task is in the trash', () => {
  it("an agent's capture inside its delegation for that task finds no review either", async () => {
    const credential = await w.world.db.app.withBusiness(w.world.business, async (tx) => {
      const minted = await mintDelegation(tx, {
        agentActorId: w.world.agentActorId,
        delegatePersonId: w.ava.personId,
        mintedByActorId: w.ava.actorId,
        purpose: 'capture_the_binned_page',
        collections: ['review'],
        actions: ['write'],
        purposeScope: { kind: 'record', id: w.taskA },
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      if (!minted.ok) throw new Error(`mintDelegation refused ${minted.refusal.code}`);
      return minted.value.credential;
    });
    const batchId = await w.world.db.app.withBusiness(w.world.business, bin);
    try {
      const asked = await w.world.asAgent(
        {
          command: 'review.capture',
          operationId: randomUUID(),
          revisionId: opened.revisionId,
        },
        credential,
      );
      expect(codeOf(asked)).toBe('NOT_FOUND');
      expect(await written()).toStrictEqual(NOTHING);
    } finally {
      await restore(batchId);
    }
  });
});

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

  it('in the trash already, all of them find no review and store nothing; restored, all of them apply', async () => {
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
    expect(await written()).toStrictEqual({
      captures: 2,
      verdicts: 1,
      decisions: 1,
      filed: 1,
      changes: 1,
    });
  });
});

// The decision's locking read of its review. `pg_stat_activity` keeps a statement's first 1,023
// bytes, and this one's `from` comes after them, so it is known by the columns it selects.
const REVIEW_LOCK = 'select c.id, c.task_id';

describe.skipIf(serverUrl === undefined)('a review and a bin that comes second', () => {
  it('a bin that comes second waits for the decision, and the decided operation still answers after it', async () => {
    const next = openedOf(detailOf(await w.open(w.ava)));
    const operationId = randomUUID();
    const decide = async () =>
      await w.as(w.ben, {
        command: 'review.decide',
        operationId,
        reviewId: next.reviewId,
        digest: next.digest,
        response: 'approve',
      });
    const binner = connect(w.world.db.appUrl);
    let binning: Promise<string> | undefined;
    let deciding: Promise<CommandResult> | undefined;
    let binned = false;
    let met: string | undefined;
    try {
      const review = await hold(w.world.db.appUrl, w.world.business, async (tx) => {
        await tx.query(
          'select 1 from public.reviews where business_id = $1 and id = $2 for update',
          [tx.businessId, next.reviewId],
        );
      });
      try {
        deciding = decide();
        await waitingOn(w.world.db.admin, 'transactionid', REVIEW_LOCK);
        binning = binner.withBusiness(w.world.business, bin).finally(() => {
          binned = true;
        });
        // The backend the bin waits on is the decision's, itself still waiting for the review.
        met = await revokedOrBehindWriter(w.world.db.admin, REVIEW_LOCK, () => binned);
      } finally {
        await review.letGo();
      }
      const decided = codeOf(await deciding);
      const batchId = await binning;
      const repeated = codeOf(await decide());
      await restore(batchId);
      expect({ met, decided, repeated }).toStrictEqual({
        met: 'behind the writer',
        decided: 'not-a-refusal',
        repeated: 'not-a-refusal',
      });
    } finally {
      await binner.close();
    }
  });
});
