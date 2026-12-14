// SPDX-License-Identifier: AGPL-3.0-only
//
// The operands `a-taken-launch-reads-its-own-delegation-...test.ts` sends each
// operation outside a taken launch's delegation, kept apart for that file's
// line cap.

import { randomUUID } from 'node:crypto';

/** Each operand the agent entry reads before the delegation, well formed, so the answer is the exclusion. */
export const OPERANDS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  'task.handback': { leaseId: randomUUID(), fence: 1, outcome: 'completed' },
  'model.call': { leaseId: randomUUID(), fence: 1, operation: 'model.replay_compose', fields: [] },
  'run.delegate_child': {
    leaseId: randomUUID(),
    fence: 1,
    helperActorId: randomUUID(),
    purpose: 'helper',
    collections: ['task'],
    actions: ['read'],
    expiresInSeconds: 60,
  },
  'run.child_handback': { outcome: 'completed' },
  // A brand voice read names a client in `clientId`, read before the delegation, and no task.
  'questionnaire.get': { clientId: randomUUID() },
  // A client's references read the same way: a client in `clientId`, and no task (#2736).
  'reference.list': { clientId: randomUUID() },
};

/** Operations whose bodies name no task: they take their own operands alone. */
export const NO_TASK: ReadonlySet<string> = new Set([
  'task.take_launch',
  'run.child_handback',
  'questionnaire.get',
  'reference.list',
]);
