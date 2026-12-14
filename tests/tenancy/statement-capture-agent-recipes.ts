// SPDX-License-Identifier: AGPL-3.0-only
//
// The agent's positive calls for the statement capture (`statement-capture-full.test.ts`):
// a pickup on the world's application, the recipes for the operations
// `role-case-bodies.ts` answers with an exception, and the reservation and live-delegation
// helpers they share. Split from `statement-capture-cases.ts` so each stays under the
// per-file cap.

import { randomUUID } from 'node:crypto';
import {
  DELEGATION_HEADER,
  pathOf,
  type CommandName,
} from '../../packages/core-wire/src/surface.ts';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import type { Harness } from '../acceptance/role-case-harness.ts';
import type { AgentRecipe } from './statement-capture-cases.ts';
import { reviewRun } from '../acceptance/review-run-recipe.ts';
import { agentPath, bearer, call } from '../acceptance/world.ts';

/** A reservation an agent may pick up, decided by the admin through the routes. */
export async function reservation(harness: Harness): Promise<string> {
  const { decided } = await harness.approvedReservation();
  if (decided.code !== 'ok') throw new Error(`capture: decide refused ${decided.code}`);
  return String((decided.body['detail'] as Record<string, unknown>)['reservationId']);
}

/**
 * The agent's live delegations, revoked through the route.
 *
 * The world has one agent and it holds one live delegation at a time: a second
 * pickup is refused `DELEGATION_ALREADY_LIVE`. The captured pickup leaves one
 * behind, so every recipe that needs a pickup of its own ends that one first,
 * through `delegation.revoke` on the world's application, as its setup.
 */
export async function endLive(harness: Harness): Promise<void> {
  const { world } = harness;
  const live = await world.db.admin.execute<{ readonly id: string }>(
    `select id from public.delegations
      where business_id = $1 and agent_actor_id = $2
        and revoked_at is null and settled_at is null and expires_at > now()`,
    [world.alpha, world.agent.actorId],
  );
  for (const { id } of live) {
    // eslint-disable-next-line no-await-in-loop
    const revoked = await harness.asPerson('delegation.revoke', { delegationId: id });
    if (revoked.code !== 'ok')
      throw new Error(`capture: delegation.revoke refused ${revoked.code}`);
  }
}

/** A pickup on the world's application, so the captured call is only what follows it. */
async function pickedUp(harness: Harness): Promise<Record<string, unknown>> {
  await endLive(harness);
  const picked = await harness.asAgent('task.pickup', {
    reservationId: await reservation(harness),
  });
  if (picked.code !== 'ok') throw new Error(`capture: pickup refused ${picked.code}`);
  return picked.body['detail'] as Record<string, unknown>;
}

/**
 * The operations `role-case-bodies.ts` answers with an exception rather than a
 * body. Each is the positive call the matrix points elsewhere for, built from
 * the same journey its comment names. `task.pickup`, `task.heartbeat` and
 * `task.handback` left this list when person work became positive (EX-01):
 * the matrix now has a person body for each, and their agent calls are
 * captured separately below so the agent path stays covered.
 */
export const AGENT_RECIPES: Partial<Record<CommandName, AgentRecipe>> = {
  // Independent verdicts use a dedicated reviewer identity and astra_review pickup.
  'review.record_run_review': async (harness) => {
    const run = await reviewRun({
      h: harness,
      person: (caller, name, body) => harness.asPerson(name, body, 'alpha', caller),
      agent: (identity, name, body, credential) =>
        call(
          harness.world.api,
          agentPath('alpha', pathOf(name)),
          { operationId: randomUUID(), ...body },
          {
            ...bearer(identity.token),
            ...(credential === undefined ? {} : { [DELEGATION_HEADER]: credential }),
          },
        ),
    });
    return { prefix: 'agent', body: run.body, credential: run.credential, token: run.agent.token };
  },
  'delegation.revoke': async (harness) => {
    const picked = await pickedUp(harness);
    return { prefix: 'person', body: { delegationId: picked['delegationId'] } };
  },
  'grant.revoke': async (harness) => {
    // A grant of its own to take away, issued to `noah` so no other case
    // loses the authority it runs on. The revocation is the route.
    const { world } = harness;
    const grantId = await world.db.app.withBusiness(world.alpha, async (tx) => {
      const issued = await issueGrant(tx, [], {
        subject: { kind: 'person', id: world.noah.personId as string },
        scope: { kind: 'business', id: null },
        collection: 'task',
        action: 'read',
        parentGrantId: null,
        grantedByActorId: world.ada.actorId as string,
      });
      if (!issued.ok) throw new Error(`capture: grant refused ${issued.refusal.code}`);
      return issued.value;
    });
    return { prefix: 'person', body: { grantId } };
  },
  // The run's worker's, never a person's (AW-01): the agent makes it under the
  // delegation its pickup minted, through the broker the world mounts.
  'model.call': async (harness) => {
    const picked = await pickedUp(harness);
    return {
      prefix: 'agent',
      body: {
        leaseId: picked['leaseId'],
        fence: picked['fence'],
        operation: 'model.replay_compose',
        // Bound to the run's own task, which a person entered: only the
        // broker finds a source business-internal (S3).
        fields: [{ name: 'tone', from: { recordId: picked['taskId'], key: 'title' } }],
      },
      credential: String(picked['credential']),
    };
  },
  // The worker's own stop on its lease (#1623 R1), with a code that needs no
  // proof in the run's records; it applies as the retained `RUN_ENDED`.
  'run.end': async (harness) => {
    const picked = await pickedUp(harness);
    return {
      prefix: 'agent',
      body: { leaseId: picked['leaseId'], fence: picked['fence'], endCode: 'TOOL_REFUSED' },
      credential: String(picked['credential']),
    };
  },
  // AW-11: the parent's hand-over on its own lease, and the helper's handback
  // on the child credential it was handed. The world has one agent login, so
  // it is its own helper here: the mint admits it, strictly narrower.
  'run.delegate_child': async (harness) => {
    const picked = await pickedUp(harness);
    return {
      prefix: 'agent',
      body: childBody(harness, picked),
      credential: String(picked['credential']),
    };
  },
  'run.child_handback': async (harness) => {
    const picked = await pickedUp(harness);
    const handed = await harness.asAgent(
      'run.delegate_child',
      childBody(harness, picked),
      String(picked['credential']),
    );
    if (handed.code !== 'ok') throw new Error(`capture: hand-over refused ${handed.code}`);
    const detail = handed.body['detail'] as Record<string, unknown>;
    return {
      prefix: 'agent',
      body: { outcome: 'completed' },
      credential: String(detail['credential']),
    };
  },
  // The launched agent's take, on its own login holding nothing: it takes its
  // open launch, or answers that it has none. Either is the take applied.
  'task.take_launch': async (harness) => {
    await endLive(harness);
    return { prefix: 'agent', body: {} };
  },
};

function childBody(
  harness: Harness,
  picked: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return {
    leaseId: picked['leaseId'],
    fence: picked['fence'],
    helperActorId: harness.world.agent.actorId,
    purpose: `capture_${randomUUID().replaceAll('-', '')}`.slice(0, 40),
    collections: ['task'],
    actions: ['read'],
    expiresInSeconds: 600,
  };
}

/**
 * The agent's own call for the operations a person now performs too. The
 * person body is the positive case above; these keep the agent prefix's
 * statement shape under the same capture, from the journey the matrix names.
 */
export const AGENT_PATH_RECIPES: Partial<Record<CommandName, AgentRecipe>> = {
  'task.pickup': async (harness) => {
    await endLive(harness);
    return { prefix: 'agent', body: { reservationId: await reservation(harness) } };
  },
  'task.heartbeat': async (harness) => {
    const picked = await pickedUp(harness);
    return {
      prefix: 'agent',
      body: { leaseId: picked['leaseId'], fence: picked['fence'] },
      credential: String(picked['credential']),
    };
  },
  'task.check': async (harness) => {
    const picked = await pickedUp(harness);
    return {
      prefix: 'agent',
      body: {
        leaseId: picked['leaseId'],
        fence: picked['fence'],
        name: 'the agent checks',
        outcome: 'passed',
      },
      credential: String(picked['credential']),
    };
  },
  'task.handback': async (harness) => {
    const picked = await pickedUp(harness);
    return {
      prefix: 'agent',
      body: {
        leaseId: picked['leaseId'],
        fence: picked['fence'],
        outcome: 'completed',
        report: { wrote: 'a draft' },
      },
      credential: String(picked['credential']),
    };
  },
};
