// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: a person's review:write revoked while their agent's capture, verdict or open waits for the review, by the store or by access.revoke, refuses the write and nothing it wrote is kept.
//
// #3822: a person's `review:write` taken away while their agent's write waits
// for the review takes effect for that write, whatever the write waits on. The
// revision opened is `a-review-delegation-ended-while-its-write-waited-keeps-
// nothing`'s; here are the capture asked and the verdict recorded, and the
// revocation as the `access.revoke` command sends it. Each write is seen parked
// on its review, held on another connection, before the right is taken; it is
// then refused, and nothing it would have written is kept.

import { describe, expect, it } from 'vitest';
import { revokeGrant } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, revokedOrBehindWriter, waitingOn } from '../support/lock-waits.ts';
import { codeOf } from '../commands/agent-fixture.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import { delegateReview } from './c35-delegated.ts';
import { ABOUT, c35World, PAGE, type C35World } from './c35-world.ts';
import {
  asManager,
  keptBy,
  readyWrite,
  sendWrite,
  trailOf,
  watched,
  type AgentWrite,
} from './agent-write-races.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#3822 revoked while waiting: DATABASE_URL is unset.');

// Every write's locking read of its review starts so. `pg_stat_activity` keeps 1,023 bytes.
const REVIEW_LOCK = 'select c.id, c.task_id';

/** ava's one `review:write` grant, which her agent's delegations draw on. */
async function avasGrant(w: C35World): Promise<string> {
  const rows = await w.world.db.admin.execute<{ readonly id: string }>(
    `select id from public.grants
      where business_id = $1 and collection = 'review' and action = 'write'
        and revoked_at is null and subject_id in ($2, $3)`,
    [w.world.business, w.ava.personId, w.ava.actorId],
  );
  const [grant] = rows;
  if (grant === undefined || rows.length > 1) throw new Error('ava holds one review:write grant');
  return grant.id;
}

/** A review write of ava's agent, on a task of her live work, resting on her one grant. */
const avas =
  (name: string) =>
  async (w: C35World): Promise<{ write: AgentWrite; grantId: string }> => ({
    write: await readyWrite(w, name),
    grantId: await avasGrant(w),
  });

/** An open for a person with no live work, so the revocation wants nothing the write holds. */
async function another(w: C35World): Promise<{ write: AgentWrite; grantId: string }> {
  // The review the open adds its revision to, and waits for.
  const opened = await w.open(w.ava);
  if (codeOf(opened) !== 'not-a-refusal') throw new Error(`review.open refused ${codeOf(opened)}`);
  const member = await enrol(w.world.db.app, w.world.business, 'hal');
  const grantId = await w.world.db.app.withBusiness(
    w.world.business,
    async (tx) =>
      await grantTo(tx, member, 'write', { kind: 'business', id: null }, false, 'review'),
  );
  const { credential } = await delegateReview(w, member, w.taskA);
  const body = { command: 'review.open', taskId: w.taskA, pageUrl: PAGE, path: ABOUT };
  return {
    write: { taskId: w.taskA, credential, body: { ...body, sourceRevision: 'rev-race' } },
    grantId,
  };
}

/** The store's own revocation, committed by itself, as `a-review-delegation-ended-...` makes it. */
const byStore = async (w: C35World, grantId: string): Promise<string> => {
  const revoker = watched(w);
  try {
    return await revoker.database.withBusiness(w.world.business, async (tx) =>
      (await revokeGrant(tx, grantId)) === null ? 'nothing revoked' : 'not-a-refusal',
    );
  } finally {
    await revoker.database.close();
  }
};

/** The person's right revoked by a manager through the command the access page sends. */
const byCommand = async (w: C35World, grantId: string): Promise<string> => {
  const revoker = watched(w);
  try {
    return await asManager(w, { command: 'access.revoke', grantId }, revoker.database);
  } finally {
    await revoker.database.close();
  }
};

/** The write parked on its task's reviews, the grant revoked, and then the reviews let go. */
async function raced(
  w: C35World,
  { write, grantId }: { readonly write: AgentWrite; readonly grantId: string },
  revoke: (w: C35World, grantId: string) => Promise<string>,
) {
  const agent = watched(w);
  const before = await keptBy(w);
  const reviews = await hold(w.world.db.appUrl, w.world.business, async (tx) => {
    await tx.query(
      'select 1 from public.reviews where business_id = $1 and task_id = $2 for update',
      [tx.businessId, write.taskId],
    );
  });
  const { operationId, answered: writing } = sendWrite(w, write, agent.database);
  let revoking: Promise<string> | undefined;
  let met: string | undefined;
  try {
    await waitingOn(w.world.db.admin, 'transactionid', REVIEW_LOCK);
    let answered = false;
    revoking = revoke(w, grantId).finally(() => {
      answered = true;
    });
    met = await revokedOrBehindWriter(w.world.db.admin, REVIEW_LOCK, () => answered);
  } finally {
    await reviews.letGo();
    await Promise.allSettled([writing, revoking]);
    await agent.database.close();
  }
  return {
    met,
    written: await writing,
    revoked: await revoking,
    deadlocks: agent.faults.filter((code) => code === '40P01'),
    kept: { before, after: await keptBy(w) },
    trail: await trailOf(w, operationId),
  };
}

const capture = avas('review.capture');
const verdict = avas('review.record_run_review');
const CASES = [
  // The store's revocation takes the grant alone, so it commits while the write waits.
  ['capture', 'the store', capture, byStore, 'revoked', 'NOT_FOUND'],
  ['verdict', 'the store', verdict, byStore, 'revoked', 'NOT_FOUND'],
  // The command answers at once where the write holds nothing it wants.
  ['open', 'access.revoke', another, byCommand, 'revoked', 'DELEGATION_NARROWED'],
  // On live work the command wants the task the verdict holds, which the verdict then lets go.
  ['verdict', 'access.revoke', verdict, byCommand, 'behind the writer', 'NOT_FOUND'],
] as const;

describe.skipIf(serverUrl === undefined)('a review write and its person’s right taken away', () => {
  it.each(CASES)(
    'a waiting %s whose person’s right is revoked by %s is refused and keeps nothing',
    async (part, _by, made, revoke, met, code) => {
      const w = await c35World(`revoked${part}`);
      try {
        await w.world.db.app.withBusiness(w.world.business, async (tx) => {
          await grantTo(tx, w.admin, 'manage', undefined, false, 'access');
        });
        const seen = await raced(w, await made(w), revoke);
        expect(seen).toStrictEqual({
          met,
          written: code,
          revoked: 'not-a-refusal',
          deadlocks: [],
          kept: { before: seen.kept.before, after: seen.kept.before },
          trail: { events: ['refused'], registered: 1 },
        });
      } finally {
        await w.world.drop();
      }
    },
    120_000,
  );
});
