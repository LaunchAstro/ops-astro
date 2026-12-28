// SPDX-License-Identifier: AGPL-3.0-only
//
// An `astra_review` pickup in C35's world, every member still in the business:
// ava's review on a task of its own, and the agent's lease and delegation to
// record its verdict on the latest revision (`review.record_run_review`).

import { randomUUID } from 'node:crypto';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import { underReview, type C35World } from './c35-world.ts';
import { openedOf, type Opened } from './c35-x-world.ts';

export interface VerdictPickup extends Opened {
  readonly taskId: string;
  readonly leaseId: string;
  readonly fence: number;
  readonly credential: string;
}

const need = (answer: CommandResult, what: string): Readonly<Record<string, unknown>> => {
  if (codeOf(answer) !== 'not-a-refusal') throw new Error(`${what} refused ${codeOf(answer)}`);
  return detailOf(answer);
};

/** ava approves the independent review of a new task's latest revision, and the agent picks it up. */
export async function pickUpForVerdict(w: C35World, title: string): Promise<VerdictPickup> {
  const { taskId } = await underReview(w, title);
  const opened = openedOf(need(await w.open(w.ava, { taskId }), 'review.open'));
  const [task] = await w.world.db.admin.execute<{ readonly revision: string }>(
    'select revision::text as revision from public.records where business_id = $1 and id = $2',
    [w.world.business, taskId],
  );
  const proposed = need(
    await w.as(w.ava, {
      command: 'task.propose',
      recordId: taskId,
      expectedRevision: Number(task?.revision),
      purpose: 'astra_review',
      maximumMinor: 3_000,
      currency: 'AUD',
      payload: { instruction: 'Review the exact revision', revision: opened },
      step: { kind: 'compose', payload: {} },
    }),
    'task.propose',
  );
  const decided = need(
    await w.as(w.ava, {
      command: 'task.decide',
      gateId: proposed['gateId'],
      versionId: proposed['versionId'],
      decision: 'approve',
      note: 'Allow the independent review run',
    }),
    'task.decide',
  );
  const picked = need(
    await w.world.asAgent({
      command: 'task.pickup',
      operationId: randomUUID(),
      reservationId: decided['reservationId'],
    }),
    'task.pickup',
  );
  return {
    ...opened,
    taskId,
    leaseId: String(picked['leaseId']),
    fence: Number(picked['fence']),
    credential: String(picked['credential']),
  };
}

/** The agent's approving verdict on the revision it picked up. */
export const verdictBody = (at: VerdictPickup): Readonly<Record<string, unknown>> => ({
  command: 'review.record_run_review',
  leaseId: at.leaseId,
  fence: at.fence,
  revisionId: at.revisionId,
  digest: at.digest,
  verdict: 'approve',
  review: 'The independent review checked this exact revision.',
});
