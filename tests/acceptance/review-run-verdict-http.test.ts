// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Real HTTP requests record an audited agent verdict and refuse person, foreign and fabricated identifiers without domain changes.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createIdentWorld, type IdentWorld } from './ident-audit-cases.ts';
import { auditMark, auditSince, domainState, expectAudited } from './ident-audit-rows.ts';
import { reviewRun, type ReviewRun } from './review-run-recipe.ts';
import { seedForeignReview } from './c35-bodies.ts';

const serverUrl = databaseUrlFromEnvironment();
let w: IdentWorld;
let run: ReviewRun;
beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await createIdentWorld('reviewrunhttp');
  run = await reviewRun(w);
}, 120_000);
afterAll(async () => {
  await w?.close();
});

describe.skipIf(serverUrl === undefined)('the independent review verdict HTTP command', () => {
  it('applies under the real delegated pickup and audits only its request digest', async () => {
    const body = { ...run.body, operationId: randomUUID() };
    const mark = await auditMark(w.h);
    const answer = await w.agent(run.agent, 'review.record_run_review', body, run.credential);
    expect(answer.code).toBe('ok');
    expectAudited('independent verdict', await auditSince(w.h, mark), {
      businessId: w.h.world.alpha,
      actorId: run.agent.actorId,
      command: 'review.record_run_review',
      operationId: body.operationId,
      outcome: 'applied',
      refusalCode: null,
      body,
    });
  });

  it('refuses a person and foreign or fabricated revisions without any domain write', async () => {
    const foreign = await seedForeignReview(
      w.h.world.db.admin,
      w.h.world.bravo,
      w.foreign.task.id,
      w.foreign.admin,
    );
    const before = await domainState(w.h, [w.h.world.alpha, w.h.world.bravo]);
    const denied = await w.person(w.h.world.noah, 'review.record_run_review', run.body);
    expect(denied.code).toBe('SCOPE_NOT_GRANTED');
    for (const revisionId of [foreign.revisionId, randomUUID()]) {
      const body = { ...run.body, revisionId, operationId: randomUUID() };
      // oxlint-disable-next-line no-await-in-loop -- compare both forms at the same HTTP boundary
      const mark = await auditMark(w.h);
      // oxlint-disable-next-line no-await-in-loop -- each request gets its own audit assertion
      const answer = await w.agent(run.agent, 'review.record_run_review', body, run.credential);
      expect(answer.code).toBe('NOT_FOUND');
      // oxlint-disable-next-line no-await-in-loop -- every tenant's audit rows are checked
      expectAudited('refused verdict', await auditSince(w.h, mark), {
        businessId: w.h.world.alpha,
        actorId: run.agent.actorId,
        command: 'review.record_run_review',
        operationId: body.operationId,
        outcome: 'refused',
        refusalCode: 'NOT_FOUND',
        body,
      });
    }
    expect(await domainState(w.h, [w.h.world.alpha, w.h.world.bravo])).toEqual(before);
  });
});
