// SPDX-License-Identifier: AGPL-3.0-only
//
// #2132: a stop answered `AUTH_SESSION_EXPIRED` is not told yet, so the worker
// tells it again. Where the sign-in stays expired, that has an end: the shipped
// worker's next passes are refused before they reach the runner, no turn, read
// or tool is sent again, and after ten such passes in a row the process writes
// the line naming the setting to check and exits 1 (`REFUSED_IN_A_ROW`,
// `main.ts`). The step's stop is then never told: its lease runs out, the sweep
// records `lease_lost` and starts the step again, as for any worker lost. The
// API and the sign-in service are fakes.

import { afterEach, expect, it, vi } from 'vitest';
import type { Transport } from '../../apps/cli/client.ts';
import { main } from '../../apps/worker/main.ts';
import { pathOf, type CommandName } from '../../packages/core-wire/src/index.ts';
import { SIGN_IN_SETTINGS } from '../support/stand-in-gotrue.ts';

const SETTINGS = {
  OPS_ASTRO_BUSINESS: 'alpha',
  ...SIGN_IN_SETTINGS,
  OPS_ASTRO_DELEGATION: 'delegation-1',
  OPS_ASTRO_WORKER_INTERVAL_MS: '0',
};
const VERBS: readonly CommandName[] = [
  'session.capabilities',
  'task.queue',
  'task.read',
  'task.propose',
  'task.pickup',
  'task.heartbeat',
  'task.dispatch',
  'model.call',
  'run.end',
];

const refusal = (code: string, status: number): Response =>
  Response.json({ refused: true, code, names: [], fixes: [] }, { status });

/** An accepted plan whose first turn's answer is lost, the sign-in expired from its stop on. */
function api(verbs: string[]): Transport {
  const queued = {
    taskId: 'task-1',
    proposedByActorId: 'agent-1',
    purpose: 'synthetic_comment',
    reservationId: 'reservation-1',
  };
  const answers: Readonly<Record<string, unknown>> = {
    'session.capabilities': { agentActorId: 'agent-1', purposeScope: { id: 'task-1' } },
    'task.read': { detail: { task: { revision: 1 } } },
    'task.propose': { detail: { version: 1, gateId: 'gate-1' } },
    'task.pickup': {
      detail: { leaseId: 'lease-1', fence: 1, attemptId: 'attempt-1', credential: 'work' },
    },
  };
  return (path) => {
    const verb = VERBS.find((one) => path.endsWith(pathOf(one))) ?? path;
    verbs.push(verb);
    if (verbs.includes('run.end')) return Promise.resolve(refusal('AUTH_SESSION_EXPIRED', 401));
    if (verb === 'task.queue') {
      const queue = verbs.includes('task.propose') ? [queued] : [];
      return Promise.resolve(Response.json({ detail: { queue } }));
    }
    if (verb === 'task.dispatch') return Promise.resolve(refusal('LAUNCH_NOT_DECIDED', 409));
    if (verb === 'model.call') return Promise.resolve(Response.json({}, { status: 502 }));
    return Promise.resolve(Response.json(answers[verb] ?? {}));
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it('a sign-in that stays expired from the stop on ends the worker, and nothing is computed again', async () => {
  const said: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    said.push(String(text));
    return true;
  });
  const verbs: string[] = [];
  const signIn = (() =>
    Promise.resolve(
      Response.json({ access_token: 'bearer-1', expires_in: 3_600 }),
    )) as typeof fetch;
  const code = await main([], SETTINGS, async () => await Promise.resolve('sent'), {
    transport: () => api(verbs),
    signIn,
  });

  expect(code).toBe(1);
  expect(said.at(-1)).toContain('OPS_ASTRO_EMAIL');
  expect(verbs.filter((verb) => verb === 'model.call')).toHaveLength(1);
  const after = new Set(verbs.slice(verbs.indexOf('run.end')));
  for (const verb of ['task.read', 'model.call', 'task.handback', 'task.pickup']) {
    expect(after, verb).not.toContain(verb);
  }
});
