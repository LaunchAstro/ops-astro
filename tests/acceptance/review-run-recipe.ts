// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable max-lines-per-function -- the review workflow and its assertions stay together */

import { declarationOf, type CommandName } from '../../packages/core-wire/src/surface.ts';
import { enrolAgent } from './cast.ts';
import { PROPOSAL } from './role-case-bodies.ts';
import type { Harness } from './role-case-harness.ts';
import type { AgentIdentity, Answer } from './world.ts';

export interface ReviewRun {
  readonly agent: AgentIdentity;
  readonly credential: string;
  readonly body: {
    readonly leaseId: string;
    readonly fence: number;
    readonly revisionId: string;
    readonly digest: string;
    readonly verdict: 'approve';
    readonly review: string;
  };
}

interface ReviewRunContext {
  readonly h: Harness;
  readonly person: (
    caller: { readonly token: string },
    name: CommandName,
    body: Readonly<Record<string, unknown>>,
  ) => Promise<Answer>;
  readonly agent: (
    identity: AgentIdentity,
    name: CommandName,
    body: Readonly<Record<string, unknown>>,
    credential?: string,
  ) => Promise<Answer>;
}

function detail(answer: Answer): Record<string, unknown> {
  if (answer.code !== 'ok') throw new Error(`review run recipe: ${answer.code}`);
  return answer.body['detail'] as Record<string, unknown>;
}

/** A real approved review-purpose pickup, with review input carried in its approved payload. */
export async function reviewRun(w: ReviewRunContext): Promise<ReviewRun> {
  const prepared = await w.h.positiveBody(declarationOf('review.record_astra_review'));
  if ('exception' in prepared) throw new Error(prepared.exception);
  const [revision] = await w.h.world.db.admin.execute<{
    readonly task_id: string;
    readonly revision_id: string;
    readonly task_revision: string;
  }>(
    `select r.task_id, v.id as revision_id, t.revision::text as task_revision
    from public.reviews r join public.review_revisions v on v.business_id = r.business_id and v.review_id = r.id
    join public.records t on t.business_id = r.business_id and t.id = r.task_id
    where r.business_id = $1 and r.id = $2 order by v.number desc limit 1`,
    [w.h.world.alpha, prepared.body['reviewId']],
  );
  if (revision === undefined) throw new Error('review run recipe: missing revision');
  const proposed = detail(
    await w.person(w.h.world.ada, 'task.propose', {
      ...PROPOSAL,
      recordId: revision.task_id,
      expectedRevision: Number(revision.task_revision),
      purpose: 'astra_review',
      payload: {
        instruction: 'Review this revision',
        revisionId: revision.revision_id,
        digest: prepared.body['digest'],
      },
    }),
  );
  const decided = detail(
    await w.person(w.h.world.ada, 'task.decide', {
      gateId: proposed['gateId'],
      versionId: proposed['versionId'],
      decision: 'approve',
      note: 'Independent revision review',
    }),
  );
  const agent = await enrolAgent(w.h.world.db, w.h.world.alpha, w.h.world.ada.actorId as string);
  const picked = detail(
    await w.agent(agent, 'task.pickup', { reservationId: decided['reservationId'] }),
  );
  return {
    agent,
    credential: String(picked['credential']),
    body: {
      leaseId: String(picked['leaseId']),
      fence: Number(picked['fence']),
      revisionId: revision.revision_id,
      digest: String(prepared.body['digest']),
      verdict: 'approve',
      review: 'Independent review checked this digest.',
    },
  };
}
