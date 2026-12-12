// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable max-lines-per-function -- each database workflow keeps its setup, assertions and cleanup together */

import { randomUUID } from 'node:crypto';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { grantTo } from '../commands/fixture.ts';
import { detailOf } from '../commands/agent-fixture.ts';
import { c35xWorld, openedOf, type Opened } from './c35-x-world.ts';

type Body = Readonly<Record<string, unknown>>;
const need = (answer: CommandResult): Record<string, unknown> => {
  if (isCommandRefusal(answer)) throw new Error(`review fixture: ${answer.code}`);
  return detailOf(answer);
};

export async function agentVerdictWorld(
  part: string,
  purpose = 'astra_review',
): Promise<AgentVerdictWorld> {
  const w = await c35xWorld(part);
  const business = w.world.business;
  await w.world.db.app.withBusiness(business, async (tx) => {
    await grantTo(tx, w.ava, 'manage', { kind: 'business', id: null }, false, 'settings');
  });
  await w.world.db.admin.execute(
    'update public.memberships set active = false, ended_at = clock_timestamp() where business_id = $1 and person_id <> $2',
    [business, w.ava.personId],
  );
  need(await w.setMode(business, w.ava, true));
  const openRevision = async () => openedOf(need(await w.open(w.ava)));
  const first = await openRevision();
  const [task] = await w.world.db.admin.execute<{ readonly revision: string }>(
    'select revision::text as revision from public.records where business_id = $1 and id = $2',
    [business, w.taskA],
  );
  const proposed = need(
    await w.as(w.ava, {
      command: 'task.propose',
      recordId: w.taskA,
      expectedRevision: Number(task?.revision),
      purpose,
      maximumMinor: 3_000,
      currency: 'AUD',
      payload: { instruction: 'Review the exact revision and record the verdict', revision: first },
      step: { kind: 'compose', payload: {} },
    }),
  );
  const decision = need(
    await w.as(w.ava, {
      command: 'task.decide',
      gateId: proposed['gateId'],
      versionId: proposed['versionId'],
      decision: 'approve',
      note: 'Allow the independent review run',
    }),
  );
  const picked = need(
    await w.world.asAgent({
      command: 'task.pickup',
      operationId: randomUUID(),
      reservationId: decision['reservationId'],
    }),
  );
  const leaseId = String(picked['leaseId']);
  const fence = Number(picked['fence']);
  const credential = String(picked['credential']);
  const [lease] = await w.world.db.admin.execute<{ readonly delegation_id: string }>(
    'select delegation_id from public.leases where business_id = $1 and id = $2',
    [business, leaseId],
  );
  if (lease === undefined) throw new Error('review fixture: missing lease');
  const record = async (at: Opened, verdict = 'approve', extra: Body = {}) => {
    const own = connect(w.world.db.appUrl);
    try {
      return await executeAgentCommand(
        own,
        business,
        { provider: 'supabase', subject: w.world.agentSubject() },
        credential,
        {
          command: 'review.record_run_review',
          operationId: randomUUID(),
          leaseId,
          fence,
          revisionId: at.revisionId,
          digest: at.digest,
          verdict,
          review: 'The independent review checked this exact revision.',
          ...extra,
        } as never,
      );
    } catch (error) {
      if (String(error).includes('undeclared') || String(error).includes('Unknown command')) {
        return { refused: true, code: 'UNDECLARED', names: [], fixes: [] } as never;
      }
      throw error;
    } finally {
      await own.close();
    }
  };
  return { ...w, first, openRevision, record, leaseId, fence, delegationId: lease.delegation_id };
}

export type AgentVerdictWorld = Awaited<ReturnType<typeof c35xWorld>> & {
  readonly first: Opened;
  readonly openRevision: () => Promise<Opened>;
  readonly record: (at: Opened, verdict?: string, extra?: Body) => Promise<CommandResult>;
  readonly leaseId: string;
  readonly fence: number;
  readonly delegationId: string;
};
