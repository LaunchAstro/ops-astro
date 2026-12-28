// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Only an independent agent and delegation unlock the exact reviewed revision; replay and later refusals preserve the boundary.
/* oxlint-disable max-lines-per-function -- the review workflow and its assertions stay together */

import { mintDelegation, openPageReview } from '../../packages/core-records/src/index.ts';
import { ABOUT, PAGE } from './c35-world.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import { agentVerdictWorld, type AgentVerdictWorld } from './agent-verdict-world.ts';

const serverUrl = databaseUrlFromEnvironment();
let w: AgentVerdictWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await agentVerdictWorld('runreview');
}, 120_000);
afterAll(async () => {
  if (w !== undefined) await w.world.drop();
});

describe.skipIf(serverUrl === undefined)('an independent agent review run', () => {
  it('records derived provenance once and unlocks only the exact reviewed revision', async () => {
    const operationId = randomUUID();
    const recorded = await w.record(w.first, 'approve', { operationId });
    expect(codeOf(recorded)).toBe('not-a-refusal');
    expect(codeOf(await w.record(w.first, 'approve', { operationId }))).toBe('not-a-refusal');
    const rows = await w.world.db.admin.execute(
      'select recorded_by_actor_id, delegation_id, lease_id, lease_fence from public.review_astra_reviews where business_id = $1 and revision_id = $2',
      [w.world.business, w.first.revisionId],
    );
    expect(rows).toEqual([
      {
        recorded_by_actor_id: w.world.agentActorId,
        delegation_id: w.delegationId,
        lease_id: w.leaseId,
        lease_fence: String(w.fence),
      },
    ]);
    expect(detailOf(await w.decide(w.ava, w.first))['singleOperatorSelfApproval']).toBe(true);
    const next = await w.openRevision();
    expect(codeOf(await w.decide(w.ava, next))).toBe('ASTRA_REVIEW_MISSING');
    expect(codeOf(await w.record(w.first))).toBe('VERSION_STALE');
  });

  it('keeps a person refusal effective until a later independent agent approval', async () => {
    const opened = await w.openRevision();
    expect(codeOf(await w.record(opened))).toBe('not-a-refusal');
    expect(codeOf(await w.astra(w.ava, opened, 'changes_requested'))).toBe('not-a-refusal');
    expect(codeOf(await w.astra(w.ava, opened, 'approve'))).toBe('not-a-refusal');
    expect(codeOf(await w.decide(w.ava, opened))).toBe('ASTRA_REVIEW_MISSING');
    expect(codeOf(await w.record(opened))).toBe('not-a-refusal');
    expect(codeOf(await w.decide(w.ava, opened))).toBe('not-a-refusal');
  });

  it('allows a reviewer different from both the author agent and its delegation', async () => {
    const authored = await w.world.db.app.withBusiness(w.world.business, async (tx) => {
      const author = randomUUID();
      await tx.query("insert into public.actors (business_id,id,kind) values ($1,$2,'agent')", [
        w.world.business,
        author,
      ]);
      const minted = await mintDelegation(tx, {
        agentActorId: author,
        delegatePersonId: w.ava.personId,
        mintedByActorId: w.ava.actorId,
        purpose: 'author_review_fixture',
        collections: ['review'],
        actions: ['write'],
        purposeScope: { kind: 'record', id: w.taskA },
        expiresAt: new Date(Date.now() + 60_000),
      });
      if (!minted.ok) throw new Error(minted.refusal.code);
      const opened = await openPageReview(tx, {
        taskId: w.taskA,
        pageUrl: PAGE,
        path: ABOUT,
        sourceRevision: randomUUID(),
        writer: {
          actorId: author,
          personId: w.ava.personId,
          delegationId: minted.value.delegation.id,
        },
      });
      if ('code' in opened) throw new Error(opened.code);
      return {
        reviewId: opened.review.id,
        revisionId: opened.revision.id,
        digest: opened.revision.digest,
      };
    });
    expect(codeOf(await w.record(authored))).toBe('not-a-refusal');
    expect(codeOf(await w.decide(w.ava, authored))).toBe('not-a-refusal');
    const audit = await w.world.db.admin.execute<{ row: string }>(
      "select to_jsonb(e)::text as row from public.audit_events e where business_id = $1 and command = 'review.record_run_review'",
      [w.world.business],
    );
    expect(audit.length).toBeGreaterThan(0);
    expect(
      audit.some((entry) =>
        entry.row.includes('The independent review checked this exact revision.'),
      ),
    ).toBe(false);
  });

  it('refuses the revision author agent even under a dedicated review delegation', async () => {
    const authored = await w.openAsAgentFor(w.ava);
    expect(codeOf(await w.record(authored))).toBe('SCOPE_NOT_GRANTED');
    expect(codeOf(await w.decide(w.ava, authored))).toBe('ASTRA_REVIEW_MISSING');
  });
});
