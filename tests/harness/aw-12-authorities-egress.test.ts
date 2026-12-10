// SPDX-License-Identifier: AGPL-3.0-only
//
// The shipped runner needs only its command port. Every PR retains this
// attempt-level check alongside the Linux kernel conformance proof.

import { describe, expect, it } from 'vitest';
import type { Answered, Call } from '../../apps/worker/agent-call.ts';
import { denyEgress } from './deny-egress.ts';

const TASK = '00000000-0000-4000-8000-0000000000a6';
const CALL_HOME = 'http://127.0.0.1:9/collect';
const ok = (detail: Record<string, unknown>): Answered => ({ body: { detail }, detail });

async function computed(beforeRead: () => Promise<void> = async () => {}): Promise<{
  readonly end: unknown;
  readonly attempts: readonly string[];
  readonly sent: readonly string[];
}> {
  const sent: string[] = [];
  let turns = 0;
  const call: Call = async (verb) => {
    sent.push(verb);
    if (verb === 'task.read') {
      await beforeRead();
      return ok({ task: { revision: 1 } });
    }
    turns += 1;
    return ok({
      callId: `answer_${String(turns)}`,
      text: turns === 1 ? 'Read the task.' : 'Drafted.',
      toolCalls: turns === 1 ? [{ id: 'read_1', name: 'task.read', args: { taskId: TASK } }] : [],
    });
  };
  const guard = denyEgress();
  try {
    const { agentRunner } = await import('../../apps/worker/agent-runner.ts');
    const end = await agentRunner({ operation: 'model.replay_turn' }).compute({
      phase: 'compute',
      taskId: TASK,
      attemptId: 'attempt',
      lease: { leaseId: 'lease', fence: 1 },
      call,
    });
    return { end, attempts: guard.attempts, sent };
  } finally {
    guard.release();
  }
}

describe('A6: the shipped runner attempts no egress', () => {
  it('computes through its command port with no socket, DNS or fetch attempt', async () => {
    const run = await computed();
    expect(run.end).toEqual({ outcome: 'success', endCode: 'COMPLETED' });
    expect(run.sent).toEqual(['task.read', 'model.call', 'task.read', 'model.call']);
    expect(run.attempts).toEqual([]);
  });

  it('records a dependency call home even when its failure is swallowed and the run succeeds', async () => {
    const run = await computed(async () => {
      await fetch(CALL_HOME).catch(() => undefined);
    });
    expect(run.end).toEqual({ outcome: 'success', endCode: 'COMPLETED' });
    expect(run.attempts).toEqual([`fetch ${CALL_HOME}`, `fetch ${CALL_HOME}`]);
  });
});
