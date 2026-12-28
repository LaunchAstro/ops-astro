// SPDX-License-Identifier: AGPL-3.0-only
//
// #2132: the shipped worker with the agent runner on an accepted plan, its
// first pass throwing before it could tell its stop. The worker keeps the
// work, and the next pass computes nothing: it sends `run.end` and no read, no
// turn and no tool. Once that is answered, a refusal included, the worker lets
// the lease go and never beats it again. On a real database:
// `tests/runs/a-lost-answer-is-told-until-the-server-answers-so-its-step-never-runs-twice.test.ts`.

import { expect, it } from 'vitest';
import { agentRunner } from '../../apps/worker/agent-runner.ts';
import { SYNTHETIC_USAGE } from '../../apps/worker/usage.ts';
import { createWorker } from '../../apps/worker/worker.ts';
import { pathOf, type CommandName } from '../../packages/core-wire/src/index.ts';

const TASK = '00000000-0000-4000-8000-000000000011';
const ATTEMPT = '00000000-0000-4000-8000-000000000012';
const WORKER_VERBS: readonly CommandName[] = [
  'session.capabilities',
  'task.queue',
  'task.read',
  'task.pickup',
  'task.heartbeat',
  'task.dispatch',
  'run.end',
];
/** What the server refuses: a plan's dispatch, and a lost answer where no call was made. */
const REFUSED: Readonly<Record<string, string>> = {
  'task.dispatch': 'LAUNCH_NOT_DECIDED',
  'run.end': 'TRANSITION_NOT_PERMITTED',
};

/** The worker with the shipped runner on one accepted plan, whose runner reads nothing; its calls in `verbs`. */
function workerWithNoReads(verbs: string[]): ReturnType<typeof createWorker> {
  const queue = [
    {
      taskId: TASK,
      proposedByActorId: 'agent-1',
      purpose: 'synthetic_comment',
      reservationId: 'reservation-1',
    },
  ];
  const answers: Readonly<Record<string, () => Record<string, unknown>>> = {
    'session.capabilities': () => ({ agentActorId: 'agent-1', purposeScope: { id: TASK } }),
    'task.queue': () => ({ detail: { queue: queue.splice(0) } }),
    // A lease already due: every pass that still holds it beats it.
    'task.pickup': () => ({
      detail: { leaseId: 'lease-1', fence: 1, attemptId: ATTEMPT, credential: 'work' },
    }),
    'task.heartbeat': () => ({ detail: {} }),
  };
  return createWorker({
    transport: (path) => {
      const verb = WORKER_VERBS.find((one) => path.endsWith(pathOf(one))) ?? path;
      verbs.push(verb);
      const code = REFUSED[verb];
      if (code !== undefined) {
        const refusal = { refused: true, code, names: [], fixes: [] };
        return Promise.resolve(Response.json(refusal, { status: 409 }));
      }
      const answer = answers[verb];
      // The runner's own read finds no API, so its first compute throws.
      if (answer === undefined) return Promise.reject(new Error('no API'));
      return Promise.resolve(Response.json(answer()));
    },
    businessKey: 'alpha',
    credential: 'agent',
    delegation: 'delegation-1',
    reporter: SYNTHETIC_USAGE,
    runner: agentRunner({ operation: 'model.replay_turn' }),
  });
}

it('a pass that threw is not computed again: the next only tells its stop, and once answered lets the lease go', async () => {
  const verbs: string[] = [];
  const worker = workerWithNoReads(verbs);
  await expect(worker.applyOnce(TASK)).rejects.toThrow('no API');
  expect(verbs).toContain('task.read');

  verbs.length = 0;
  expect(await worker.applyOnce(TASK)).toEqual({
    ended: { taskId: TASK, outcome: 'unknown_provider_outcome', endCode: 'ANSWER_LOST' },
  });
  expect(verbs).toEqual(['task.heartbeat', 'task.dispatch', 'run.end']);

  verbs.length = 0;
  expect(await worker.applyOnce(TASK)).toEqual({ idle: { taskId: TASK } });
  expect(verbs).not.toContain('task.heartbeat');
  expect(verbs).toContain('task.queue');
});
