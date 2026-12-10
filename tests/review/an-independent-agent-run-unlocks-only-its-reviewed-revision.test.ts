// SPDX-License-Identifier: AGPL-3.0-only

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
        lease_fence: w.fence,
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

  it('refuses the revision author agent even under a dedicated review delegation', async () => {
    const authored = await w.openAsAgentFor(w.ava);
    expect(codeOf(await w.record(authored))).toBe('SCOPE_NOT_GRANTED');
    expect(codeOf(await w.decide(w.ava, authored))).toBe('ASTRA_REVIEW_MISSING');
  });
});
