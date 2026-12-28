// SPDX-License-Identifier: AGPL-3.0-only
//
// The site runner's review captures against the real queue and API (#2013): C35's world
// (`c35-world.ts`) with a review's capture put on the queue as a person's approved
// `review_capture` step, the runner's agent calls through the agent envelope as the host
// makes them, and a replay of the agency's about page behind the fence's transport.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { AgentCall } from '../../apps/site-runner/claims.ts';
import {
  CAPTURE_PURPOSE,
  reviewCaptures,
  type Captured,
  type SizedBrowser,
} from '../../apps/site-runner/review-captures.ts';
import type { CapturePool, Transport } from '../../packages/core-connectors/src/index.ts';
import {
  carryDueOnto,
  type BusinessId,
  type Database,
} from '../../packages/core-records/src/index.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import type { C35World, Reviewed } from '../review/c35-world.ts';
import { AGENCY_POOL, PAGE, SHEET, publicResolver, replay } from './c35-runner-site.ts';
import { runnerLogin, type RunnerLogin } from './runner-login.ts';

export { AGENCY_POOL, PAGE, SHEET, publicResolver, replay };

const need = (result: CommandResult, what: string): Record<string, unknown> => {
  if (isCommandRefusal(result)) throw new Error(`c35 runner world: ${what} refused ${result.code}`);
  return { ...(result.detail as Record<string, unknown>), revision: result.revision };
};

/** ava puts the review's capture on the queue: a `review_capture` step on its task, approved. */
export async function queueCapture(w: C35World, reviewed: Reviewed): Promise<void> {
  const [row] = await w.world.db.admin.execute<{ readonly revision: string }>(
    'select revision::text as revision from public.records where business_id = $1 and id = $2',
    [w.world.business, reviewed.taskId],
  );
  const proposed = need(
    await w.as(w.ava, {
      command: 'task.propose',
      recordId: reviewed.taskId,
      expectedRevision: Number(row?.revision),
      purpose: CAPTURE_PURPOSE,
      maximumMinor: 1,
      currency: 'AUD',
      payload: { instruction: 'capture the page under review' },
      step: { kind: 'compose', payload: {} },
    }),
    'task.propose',
  );
  need(
    await w.as(w.ava, {
      command: 'task.decide',
      gateId: proposed['gateId'],
      versionId: proposed['versionId'],
      decision: 'approve',
      note: 'capture it',
    }),
    'task.decide',
  );
}

/** Every agent call the runner made: its verb, its body and the pickup it went under. */
export interface Sent {
  readonly verb: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly pickup: string | undefined;
  readonly answer: unknown;
}

/** The runner's agent calls through the agent envelope, each recorded with its answer. */
export function agentCalls(w: C35World): AgentCall & { readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const call: AgentCall = async (verb, body, pickup) => {
    const result = await w.world.asAgent(
      { command: verb, operationId: randomUUID(), ...body },
      pickup,
    );
    const answered = isCommandRefusal(result)
      ? { refused: result.code }
      : { detail: result.detail as Readonly<Record<string, unknown>> };
    sent.push({ verb, body, pickup, answer: answered });
    return answered;
  };
  return Object.assign(call, { sent });
}

const logins = new WeakMap<C35World, Promise<RunnerLogin>>();

/** The runner's own login (#1966) in this world, made at its first pass. */
async function runnerOf(w: C35World): Promise<RunnerLogin> {
  const made = logins.get(w) ?? runnerLogin(w.world.db, [w.world.business]);
  logins.set(w, made);
  return await made;
}

/** The world dropped, the runner's login first when a pass made one. */
export async function dropWorld(w: C35World): Promise<void> {
  await (await logins.get(w))?.drop();
  await w.world.drop();
}

/**
 * The runner asks the database whether a carry is due, as it may read no comment; the API asks
 * `carryDueOnto`. One rule in two places, so both are asked of every revision and must agree.
 */
async function carriesAgree(w: C35World): Promise<void> {
  const { db } = await runnerOf(w);
  const { business } = w.world;
  const revisions = await w.world.db.admin.execute<{ readonly id: string }>(
    'select id from public.review_revisions where business_id = $1 order by created_at, id',
    [business],
  );
  for (const { id } of revisions) {
    // oxlint-disable-next-line no-await-in-loop -- one revision at a time
    const asked = await w.world.db.app.withBusiness(
      business,
      async (tx) => await carryDueOnto(tx, id),
    );
    // oxlint-disable-next-line no-await-in-loop
    const [answered] = await db.withBusiness(
      business,
      async (tx) =>
        await tx.query<{ readonly due: boolean }>('select ops.site_runner_carry_due($1) as due', [
          id,
        ]),
    );
    expect(answered?.due, `a carry onto ${id}`).toBe(asked);
  }
}

/** One capture pass of the runner as the host composes it, on `transport` and `browserAt`. */
export const capturePass = async (
  w: C35World,
  at: {
    readonly call: AgentCall;
    readonly transport: Transport;
    readonly browserAt: SizedBrowser;
    readonly pool?: CapturePool;
    /** The runner's own login unless told. */
    readonly db?: Database;
  },
): Promise<readonly Captured[]> => {
  await carriesAgree(w);
  const pass = reviewCaptures({
    call: at.call,
    db: at.db ?? (await runnerOf(w)).db,
    business: w.world.business as BusinessId,
    capture: { pool: at.pool ?? AGENCY_POOL, resolve: publicResolver, transport: at.transport },
    browserAt: at.browserAt,
  });
  try {
    return await pass();
  } finally {
    await carriesAgree(w);
  }
};

/** The task's newest lease, as the administrator sees it. */
export async function leaseOn(
  w: C35World,
  taskId: string,
): Promise<{ readonly id: string; readonly state: string; readonly holder: string } | undefined> {
  const [row] = await w.world.db.admin.execute<{ id: string; state: string; holder: string }>(
    `select id, state, holder_actor_id::text as holder from public.leases
      where task_id = $1 order by fence desc limit 1`,
    [taskId],
  );
  return row;
}
