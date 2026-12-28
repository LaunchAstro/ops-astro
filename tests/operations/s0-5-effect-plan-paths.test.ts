// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: the plan paths the positive fixtures miss (SEC3BFINAL L1 to L3: accept, handback with a successor, a revision after requested changes) write only the record kinds their commands declare
//
// S0-5, the effect metadata proved on the plan paths the positive fixtures miss
// (SEC3BFINAL L1 to L3), on the person's route: the accept that clears the
// decision item a proposal raised, the handback whose successor is the reviewed
// output (AW-08), and the lease holder's revision after requested changes
// (AW-09). Each path runs alone, must answer ok, must write the kinds it drives,
// and must write nothing its command does not declare. Every catalogue
// command's own positive fixture is `s0-5-effect-metadata`.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_SURFACE, type CommandName } from '../../packages/core-wire/src/index.ts';
import { createHarness, type Harness } from '../acceptance/role-case-harness.ts';
import { PROPOSAL } from '../acceptance/role-case-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { pathFaults, type EffectPath } from './s0-5-effect-diff.ts';

if (serverUrl === undefined) {
  console.warn('operations/s0-5-effect-plan-paths: DATABASE_URL is unset, so nothing below ran.');
}

let harness: Harness;

const detailOf = (answer: { readonly body: Record<string, unknown> }): Record<string, unknown> =>
  answer.body['detail'] as Record<string, unknown>;

/** The admin's own plan, approved and picked up (EX-01), and its handback with a successor (AW-08). */
async function ownPlanLease(): Promise<{
  readonly recordId: string;
  readonly lineageId: string;
  readonly handback: Record<string, unknown>;
}> {
  const task = await harness.freshTask(`s0-5 path ${randomUUID()}`);
  const proposed = await harness.asPerson('task.propose', {
    recordId: task.id,
    expectedRevision: task.revision,
    ...PROPOSAL,
  });
  const { gateId, versionId, lineageId } = detailOf(proposed);
  const decided = await harness.asPerson('task.decide', {
    gateId,
    versionId,
    decision: 'approve',
    note: 'approved so its lease hands back',
  });
  const picked = detailOf(
    await harness.asPerson('task.pickup', { reservationId: detailOf(decided)['reservationId'] }),
  );
  const handback = {
    leaseId: picked['leaseId'],
    fence: picked['fence'],
    outcome: 'completed',
    report: { summary: 'the reviewed output' },
    successor: PROPOSAL,
  };
  return { recordId: task.id, lineageId: String(lineageId), handback };
}

const codeOf = async (name: CommandName, body: Record<string, unknown>): Promise<string> =>
  (await harness.asPerson(name, body)).code;

const PATHS: readonly EffectPath[] = [
  {
    // The proposal raised a decision item for the admin; the accept clears it.
    name: 'task.accept_plan',
    code: 'ok',
    drives: ['inbox_items'],
    prepare: async () => {
      const accept = COMMAND_SURFACE.find((one) => one.name === 'task.accept_plan');
      if (accept === undefined) throw new Error('task.accept_plan is not in the surface');
      const gate = await harness.positiveBody(accept);
      if ('exception' in gate) throw new Error(gate.exception);
      return async () => await codeOf('task.accept_plan', gate.body);
    },
  },
  {
    // AW-08: the successor a handback writes is the reviewed output.
    name: 'task.handback',
    code: 'ok',
    drives: ['reviewed_outputs'],
    prepare: async () => {
      const { handback } = await ownPlanLease();
      return async () => await codeOf('task.handback', handback);
    },
  },
  {
    // AW-09: the lease holder's revision after requested changes is its output too.
    name: 'task.propose',
    code: 'ok',
    drives: ['reviewed_outputs'],
    prepare: async () => {
      const { recordId, lineageId, handback } = await ownPlanLease();
      const successor = detailOf(await harness.asPerson('task.handback', handback));
      const asked = await harness.asPerson('task.decide', {
        gateId: successor['successorGateId'],
        versionId: successor['successorVersionId'],
        decision: 'request_changes',
        note: 'revise it',
      });
      if (asked.code !== 'ok') throw new Error(`request changes refused ${asked.code}`);
      const read = await harness.asPerson('task.read', { recordId });
      const expectedRevision = (read.body['task'] as { revision: number }).revision;
      const body = { recordId, expectedRevision, ...PROPOSAL, lineageId };
      return async () => await codeOf('task.propose', body);
    },
  },
];

describe.skipIf(serverUrl === undefined)('S0-5 gate coverage: the plan paths, proved', () => {
  beforeAll(async () => {
    harness = await createHarness('s05_plan_paths');
  }, 180_000);

  afterAll(async () => {
    await harness?.close();
  });

  it.each(PATHS)(
    'S0-5 gate coverage (paths): $name, writing $drives, declares what it writes',
    async (path) => {
      expect(await pathFaults(harness.world.db.admin, path)).toStrictEqual([]);
    },
    120_000,
  );
});
