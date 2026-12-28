// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { expect, it } from 'vitest';
import {
  TASK,
  PERSON,
  AGENT,
  assignmentWorld,
  assignmentApp,
  chooseAssignment,
  retryAssignment,
  copied,
} from './p05-assignment-recovery-support.tsx';

/** The tab storage key the assignment custody keeps held attempts under. */
const ATTEMPTS = 'ops-astro.assignment-attempts';

for (const surface of ['page', 'panel', 'board'] as const) {
  // Assign to AI's picker is hidden for now (#3408, AI_ASSIGN_HIDDEN), so no
  // new own-agent choice can be made here. An own-agent assignment held from
  // before it went still has its answer to recover: its retry sends the kept
  // attempt unchanged, once, after the task has moved on.
  it(
    'actual App ' +
      surface +
      ' own-agent retry of an attempt held from before the picker was hidden freezes delegation, revision and operation identity',
    async () => {
      const exact = {
        recordId: TASK,
        fields: { agent: AGENT },
        expectedRevision: 4,
      };
      // Still current: the retry sends the kept attempt as it was, and it applies once.
      const current = await keptOwnAgentAttempt();
      const world = assignmentWorld();
      const app = await assignmentApp(world, current.storage, surface);
      expect(world.writes).toHaveLength(0);
      await retryAssignment(app);
      expect(world.writes).toHaveLength(1);
      expect(world.writes[0]?.body).toMatchObject({ ...exact, operationId: current.operationId });
      expect(world.applications).toHaveLength(1);
      await app.view.unmount();
      // The task moved on: the retry still carries revision 4 and the same
      // operation, never rebased onto the newer revision, so nothing applies.
      const stale = await keptOwnAgentAttempt();
      const moved = assignmentWorld();
      moved.advance();
      const later = await assignmentApp(moved, stale.storage, surface);
      await retryAssignment(later);
      expect(moved.writes).toHaveLength(1);
      expect(moved.writes[0]?.body).toMatchObject({ ...exact, operationId: stale.operationId });
      expect(moved.applications).toHaveLength(0);
    },
  );
}

/**
 * A tab's held own-agent attempt, as one made before the picker was hidden
 * left it: the stored copy of a held person choice, with its operand swapped
 * for the agent and a fresh operation id. Owner and revision stay as stored.
 */
async function keptOwnAgentAttempt(): Promise<{ storage: Storage; operationId: string }> {
  const probe = await assignmentApp(assignmentWorld());
  await chooseAssignment(probe, 'page', PERSON);
  const storage = copied(probe.storage);
  await probe.view.unmount();
  const raw = storage.getItem(ATTEMPTS);
  expect(raw, 'a held person choice keeps a stored copy').not.toBeNull();
  const slot = JSON.parse(raw ?? '{}') as {
    tasks: Record<string, { operationId: string; revision: number; fields: object }>;
  };
  expect(slot.tasks[TASK]?.revision).toBe(4);
  const operationId = '00000000-0000-4000-8000-00000000a9e1';
  slot.tasks[TASK] = { operationId, revision: 4, fields: { agent: AGENT } };
  storage.setItem(ATTEMPTS, JSON.stringify(slot));
  return { storage, operationId };
}
