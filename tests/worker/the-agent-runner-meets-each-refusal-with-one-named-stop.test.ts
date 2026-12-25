// SPDX-License-Identifier: AGPL-3.0-only
//
// The agent runner meets every refusal with one named stop of the run outcome
// contract, and sends `run.end` only for a stop no one else records:
// - a turn refused by the broker is the broker's recorded stop, never sent again;
// - a lease code stays `lease_lost`, on a turn or a tool, never `TOOL_REFUSED`;
// - authority already gone (`DELEGATION_NOT_LIVE`, an ended session) is
//   `AUTHORITY_LOST`, which the stop that took it, or the sweep, records;
// - the door's refusals while the delegation is live are the worker's to send;
// - any other code falls back to `TURN_MALFORMED` or `TOOL_REFUSED`, so the
//   outcome is never undefined.
// An attempt is computed once: a second compute on it sends nothing and ends
// `ANSWER_LOST`, so the worker lets the work go for the server's sweep to record.

import { describe, expect, it } from 'vitest';
import { agentRunner } from '../../apps/worker/agent-runner.ts';
import type { Answered, Call, Unanswered } from '../../apps/worker/agent-call.ts';
import type { StepContext } from '../../apps/worker/step-runner.ts';
import { SYNTHETIC_USAGE } from '../../apps/worker/usage.ts';
import { createWorker } from '../../apps/worker/worker.ts';
import {
  outcomeOf,
  pathOf,
  RUN_OUTCOMES,
  type CommandName,
  type EndCode,
} from '../../packages/core-wire/src/index.ts';

const TASK = '00000000-0000-4000-8000-000000000011';
const ATTEMPT = '00000000-0000-4000-8000-000000000012';
const WORKER_VERBS: readonly CommandName[] = [
  'session.capabilities',
  'task.queue',
  'task.read',
  'task.pickup',
  'task.heartbeat',
  'task.dispatch',
];

interface Sent {
  readonly verb: string;
  readonly body: Record<string, unknown>;
}

const answered = (detail: Record<string, unknown>): Promise<Answered> =>
  Promise.resolve({ body: { detail }, detail });

const refused = (code: string): Promise<Unanswered> =>
  Promise.resolve({ refused: { code, names: [] } });

type Where = 'first read' | 'turn' | 'tool';

/** A door that refuses with `code` at `where`, and answers everything else. */
function doorRefusing(where: Where, code: string, sent: Sent[]): Call {
  let reads = 0;
  return (verb, body) => {
    sent.push({ verb, body: body as Record<string, unknown> });
    if (verb === 'task.read') {
      reads += 1;
      if (where === 'first read' || (where === 'tool' && reads > 1)) return refused(code);
      return answered({ task: { revision: 1 } });
    }
    if (verb === 'model.call') {
      if (where === 'turn') return refused(code);
      return answered({
        callId: 'answer-1',
        text: 'Reading the task.',
        toolCalls: [{ id: 'tool-1', name: 'task.read', args: { taskId: TASK } }],
      });
    }
    return answered({});
  };
}

const contextOf = (call: Call, attemptId: string = ATTEMPT): StepContext => ({
  phase: 'compute',
  taskId: TASK,
  attemptId,
  lease: { leaseId: 'lease-1', fence: 1 },
  call,
});

/** One attempt refused with `code` at `where`: its end, and the codes it sent through `run.end`. */
async function endOf(where: Where, code: string) {
  const sent: Sent[] = [];
  const end = await agentRunner({ operation: 'model.replay_turn' }).compute(
    contextOf(doorRefusing(where, code, sent)),
  );
  const ends = sent.filter((one) => one.verb === 'run.end').map((one) => one.body['endCode']);
  return { end, ends };
}

const named = (endCode: EndCode) => ({ outcome: outcomeOf(endCode), endCode });

describe('a refused turn', () => {
  it.each([
    ['RATE_LIMITED', 'RATE_LIMITED'],
    ['BUDGET_UNAVAILABLE', 'BUDGET_UNAVAILABLE'],
    ['CALL_LIMIT_REACHED', 'CALL_LIMIT_REACHED'],
    ['TURN_ORDINAL_STALE', 'TURN_ORDINAL_STALE'],
    ['ANSWER_ENDED', 'ANSWER_LOST'],
  ] as const)('%s is the broker recorded stop %s, never sent again', async (code, endCode) => {
    const { end, ends } = await endOf('turn', code);
    expect(end).toEqual(named(endCode));
    expect(ends).toEqual([]);
  });

  it.each(['LEASE_EXPIRED', 'LEASE_NOT_OWNED'] as const)('%s stays lease_lost', async (code) => {
    const { end, ends } = await endOf('turn', code);
    expect(end).toEqual({ outcome: 'lease_lost', endCode: code });
    expect(ends).toEqual([]);
  });

  it.each(['DELEGATION_NOT_LIVE', 'AUTH_SESSION_EXPIRED', 'AUTH_NO_AGENT_IDENTITY'])(
    '%s is AUTHORITY_LOST, never sent',
    async (code) => {
      const { end, ends } = await endOf('turn', code);
      expect(end).toEqual(named('AUTHORITY_LOST'));
      expect(ends).toEqual([]);
    },
  );

  it.each([
    'SCOPE_NOT_GRANTED',
    'GATE_SHUT',
    'DELEGATION_EXCLUDES_OPERATION',
    'OPERATION_ID_REUSED',
  ])('the door refusal %s is sent through run.end as itself', async (code) => {
    const { end, ends } = await endOf('turn', code);
    expect(end).toEqual(named(code as EndCode));
    expect(ends).toEqual([code]);
  });

  // The last is a name every object carries: not an end code either.
  it.each(['FIELD_VALUE_INVALID', 'A_CODE_NO_ONE_NAMED', 'toString'])(
    '%s falls back to TURN_MALFORMED, sent through run.end',
    async (code) => {
      const { end, ends } = await endOf('turn', code);
      expect(end).toEqual(named('TURN_MALFORMED'));
      expect(ends).toEqual(['TURN_MALFORMED']);
    },
  );
});

describe("a refused read or tool, in the agent's loop or before it", () => {
  it.each(['tool', 'first read'] as const)(
    'a lease code on the %s stays lease_lost',
    async (where) => {
      const { end, ends } = await endOf(where, 'LEASE_NOT_OWNED');
      expect(end).toEqual({ outcome: 'lease_lost', endCode: 'LEASE_NOT_OWNED' });
      expect(ends).toEqual([]);
    },
  );

  it.each(['tool', 'first read'] as const)(
    'lost authority on the %s is AUTHORITY_LOST',
    async (where) => {
      const { end, ends } = await endOf(where, 'DELEGATION_NOT_LIVE');
      expect(end).toEqual(named('AUTHORITY_LOST'));
      expect(ends).toEqual([]);
    },
  );

  it('a door refusal on a tool is sent through run.end as itself', async () => {
    const { end, ends } = await endOf('tool', 'GATE_SHUT');
    expect(end).toEqual(named('GATE_SHUT'));
    expect(ends).toEqual(['GATE_SHUT']);
  });

  it('any other refusal on a tool is TOOL_REFUSED, sent through run.end', async () => {
    const { end, ends } = await endOf('tool', 'CHANGE_ENVELOPE_EXCEEDED');
    expect(end).toEqual(named('TOOL_REFUSED'));
    expect(ends).toEqual(['TOOL_REFUSED']);
  });
});

it('no refusal anywhere gives an outcome the contract does not name', async () => {
  const codes = [
    'RATE_LIMITED',
    'ANSWER_ENDED',
    'LEASE_EXPIRED',
    'DELEGATION_NOT_LIVE',
    'AUTH_SESSION_EXPIRED',
    'AUTH_NO_AGENT_IDENTITY',
    'FIELD_VALUE_INVALID',
    'GATE_SHUT',
    'CHANGE_ENVELOPE_EXCEEDED',
    'A_CODE_NO_ONE_NAMED',
  ];
  const wheres: readonly Where[] = ['first read', 'turn', 'tool'];
  const ends = await Promise.all(
    wheres.flatMap((where) => codes.map(async (code) => (await endOf(where, code)).end)),
  );
  for (const end of ends) {
    expect(RUN_OUTCOMES).toContain(end.outcome);
    expect(end.outcome).toBe(outcomeOf(end.endCode));
  }
});

it('a second compute on the same attempt is refused and sends nothing; another attempt computes', async () => {
  const runner = agentRunner({ operation: 'model.replay_turn' });
  const first: Sent[] = [];
  await runner.compute(contextOf(doorRefusing('turn', 'RATE_LIMITED', first)));

  const again: Sent[] = [];
  expect(await runner.compute(contextOf(doorRefusing('turn', 'RATE_LIMITED', again)))).toEqual({
    outcome: 'unknown_provider_outcome',
    endCode: 'ANSWER_LOST',
  });
  expect(again).toEqual([]);

  const other: Sent[] = [];
  const end = await runner.compute(
    contextOf(doorRefusing('turn', 'RATE_LIMITED', other), '00000000-0000-4000-8000-000000000013'),
  );
  expect(end).toEqual(named('RATE_LIMITED'));
});

/** The worker with the shipped runner on one accepted plan, whose runner finds no API; its calls in `verbs`. */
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
      if (verb === 'task.dispatch') {
        const refusal = { refused: true, code: 'LAUNCH_NOT_DECIDED', names: [], fixes: [] };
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

it('a pass that threw is not computed again: the next ends it, sends no stop, and lets the lease go', async () => {
  const verbs: string[] = [];
  const worker = workerWithNoReads(verbs);
  await expect(worker.applyOnce(TASK)).rejects.toThrow('no API');
  expect(verbs).toContain('task.read');

  verbs.length = 0;
  expect(await worker.applyOnce(TASK)).toEqual({
    ended: { taskId: TASK, outcome: 'unknown_provider_outcome', endCode: 'ANSWER_LOST' },
  });
  expect(verbs).toEqual(['task.heartbeat', 'task.dispatch']);

  verbs.length = 0;
  expect(await worker.applyOnce(TASK)).toEqual({ idle: { taskId: TASK } });
  expect(verbs).not.toContain('task.heartbeat');
  expect(verbs).toContain('task.queue');
});
