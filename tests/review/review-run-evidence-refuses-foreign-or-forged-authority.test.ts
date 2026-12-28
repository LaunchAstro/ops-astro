// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Foreign business and task identifiers, forged provenance, ordinary delegations and revoked grants leave no review evidence.
/* oxlint-disable max-lines-per-function -- each database workflow keeps its setup, assertions and cleanup together */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import { B_PAGE, B_FILE } from './c35-world.ts';
import { openedOf } from './c35-x-world.ts';
import { agentVerdictWorld, type AgentVerdictWorld } from './agent-verdict-world.ts';

const serverUrl = databaseUrlFromEnvironment();
let w: AgentVerdictWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await agentVerdictWorld('reviewrefuse');
}, 120_000);
afterAll(async () => {
  if (w !== undefined) await w.world.drop();
});

async function raw(overrides: Readonly<Record<string, unknown>> = {}): Promise<void> {
  const row = {
    business: w.world.business,
    id: randomUUID(),
    ...w.first,
    actor: w.world.agentActorId,
    person: w.ava.personId,
    lease: w.leaseId,
    fence: w.fence,
    delegation: w.delegationId,
    ...overrides,
  };
  await w.world.db.app.withBusiness(w.world.business, async (tx) => {
    await tx.query(
      `insert into public.review_astra_reviews
      (business_id,id,review_id,revision_id,digest,verdict,review,recorded_by_actor_id,
       recorded_by_person_id,lease_id,lease_fence,delegation_id)
      values ($1,$2,$3,$4,$5,'approve','run proof',$6,$7,$8,$9,$10)`,
      [
        row.business,
        row.id,
        row.reviewId,
        row.revisionId,
        row.digest,
        row.actor,
        row.person,
        row.lease,
        row.fence,
        row.delegation,
      ],
    );
  });
}

const count = async (): Promise<number> =>
  Number(
    (
      await w.world.db.admin.execute<{ n: string }>(
        'select count(*) as n from public.review_astra_reviews where business_id = $1',
        [w.world.business],
      )
    )[0]?.n,
  );

describe.skipIf(serverUrl === undefined)('review run evidence authority', () => {
  it('keeps the agent decision boundary and refuses person-written run evidence', async () => {
    expect(
      codeOf(
        await w.as(w.ava, {
          command: 'review.record_run_review',
          leaseId: w.leaseId,
          fence: w.fence,
          revisionId: w.first.revisionId,
          digest: w.first.digest,
          verdict: 'approve',
          review: 'note',
        }),
      ),
    ).toBe('SCOPE_NOT_GRANTED');
    expect(
      codeOf(
        await w.record(w.first, 'approve', {
          command: 'review.decide',
          reviewId: w.first.reviewId,
          response: 'approve',
        }),
      ),
    ).toBe('DELEGATION_EXCLUDES_OPERATION');
    expect(await count()).toBe(0);
  });

  it('refuses fabricated and foreign revisions alike and binds the lease to its own task', async () => {
    const foreign = openedOf(detailOf(await w.open(w.eve, { taskId: w.betaTask }, w.beta)));
    const other = openedOf(
      detailOf(await w.open(w.ava, { taskId: w.taskB, pageUrl: B_PAGE, path: B_FILE })),
    );
    // A foreign business and a missing revision cannot be distinguished.
    expect(codeOf(await w.record(foreign))).toBe('NOT_FOUND');
    expect(codeOf(await w.record({ ...w.first, revisionId: randomUUID() }))).toBe('NOT_FOUND');
    // A valid-looking revision outside the leased task never writes evidence.
    expect(codeOf(await w.record(other))).toBe('NOT_FOUND');
    expect(codeOf(await w.record(w.first, 'approve', { fence: w.fence + 1 }))).toBe(
      'LEASE_NOT_OWNED',
    );
    expect(await count()).toBe(0);
  });

  it('refuses partial, person, wrong-person and wrong-fence provenance at the database boundary', async () => {
    await expect(raw({ delegation: null })).rejects.toThrow();
    await expect(raw({ actor: w.ava.actorId })).rejects.toThrow(/independent live review lease/u);
    await expect(raw({ person: w.ben.personId })).rejects.toThrow(/independent live review lease/u);
    await expect(raw({ fence: w.fence + 1 })).rejects.toThrow(/independent live review lease/u);
    await expect(raw({ lease: null, fence: null, delegation: null })).rejects.toThrow(
      /person records their own note/u,
    );
    expect(await count()).toBe(0);
  });

  it('ordinary task pickups carry no review authority and cannot supply qualifying evidence', async () => {
    const ordinary = await agentVerdictWorld('ordinaryreview', 'compose');
    try {
      expect(codeOf(await ordinary.record(ordinary.first))).toBe('DELEGATION_OUT_OF_PURPOSE');
      const rows = await ordinary.world.db.admin.execute(
        'select id from public.review_astra_reviews where business_id = $1',
        [ordinary.world.business],
      );
      expect(rows).toEqual([]);
    } finally {
      await ordinary.world.drop();
    }
  });

  it('a revoked review key prevents a new verdict and prevents replay releasing a prior success', async () => {
    const operationId = randomUUID();
    expect(codeOf(await w.record(w.first, 'approve', { operationId }))).toBe('not-a-refusal');
    await w.world.db.admin.execute(
      `update public.grants set revoked_at = clock_timestamp()
      where business_id = $1 and subject_id = $2 and collection = 'review' and action = 'write'`,
      [w.world.business, w.ava.personId],
    );
    expect(codeOf(await w.record(w.first))).toBe('DELEGATION_NARROWED');
    expect(codeOf(await w.record(w.first, 'approve', { operationId }))).toBe('DELEGATION_NARROWED');
    expect(await count()).toBe(1);
  });
});
