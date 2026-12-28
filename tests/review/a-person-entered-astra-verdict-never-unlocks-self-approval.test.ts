// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Person-entered review notes cannot unlock a new self-approval through either the command or a direct database insert.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import { c35xWorld, openedOf, type C35XWorld } from './c35-x-world.ts';

const serverUrl = databaseUrlFromEnvironment();
let w: C35XWorld;

beforeAll(async () => {
  if (serverUrl !== undefined) w = await c35xWorld('personalreview');
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

describe.skipIf(serverUrl === undefined)('a person-entered review', () => {
  it('keeps the note but cannot unlock the author’s self-approval', async () => {
    expect(codeOf(await w.setMode(w.beta, w.eve, true))).toBe('not-a-refusal');
    const opened = openedOf(detailOf(await w.open(w.eve, { taskId: w.betaTask }, w.beta)));
    expect(codeOf(await w.astra(w.eve, opened, 'approve', w.beta))).toBe('not-a-refusal');
    expect(codeOf(await w.decide(w.eve, opened, w.beta))).toBe('ASTRA_REVIEW_MISSING');
    const rows = await w.world.db.admin.execute<{ readonly verdict: string }>(
      'select verdict from public.review_astra_reviews where business_id = $1 and revision_id = $2',
      [w.beta, opened.revisionId],
    );
    expect(rows).toEqual([{ verdict: 'approve' }]);
    expect(await w.decisions(w.beta)).toEqual([]);
  });

  it('cannot unlock a self-approval inserted directly into the database', async () => {
    expect(codeOf(await w.setMode(w.beta, w.eve, true))).toBe('not-a-refusal');
    const opened = openedOf(detailOf(await w.open(w.eve, { taskId: w.betaTask }, w.beta)));
    expect(codeOf(await w.astra(w.eve, opened, 'approve', w.beta))).toBe('not-a-refusal');
    const inserted = w.world.db.app.withBusiness(w.beta, async (tx) => {
      await tx.query(
        `insert into public.review_decisions
           (business_id, id, review_id, revision_id, digest, response, author_person_id,
            decided_by_actor_id, decided_by_person_id, single_operator_self_approval)
         values ($1, $2, $3, $4, $5, 'approve', $6, $7, $6, true)`,
        [
          w.beta,
          randomUUID(),
          opened.reviewId,
          opened.revisionId,
          opened.digest,
          w.eve.personId,
          w.eve.actorId,
        ],
      );
    });
    await expect(inserted).rejects.toThrow(/no approving Astra review/u);
  });
});
