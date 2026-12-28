// SPDX-License-Identifier: AGPL-3.0-only
//
// #3824: the API can answer `QUOTA_EXCEEDED` before it looks at the request at
// all (`docs/local/API.md`, the admission order), so nothing is recorded and the
// operation id is still good. The worker keeps its work and its id then, and a
// later pass finishes it: one provider call, one comment, one proposal. A
// refusal that did settle something still ends the work. The API here is a fake
// with a register: a write sent again under its own id replays its first answer.

import { describe, expect, it } from 'vitest';
import type { Transport } from '../../apps/cli/client.ts';
import { SYNTHETIC_USAGE } from '../../apps/worker/usage.ts';
import { createWorker } from '../../apps/worker/worker.ts';
import { pathOf, type CommandName } from '../../packages/core-wire/src/index.ts';
import { COMPUTES_NOTHING } from '../support/computes-nothing-runner.ts';

const VERBS: readonly CommandName[] = [
  'session.capabilities',
  'task.queue',
  'task.read',
  'task.propose',
  'task.pickup',
  'task.dispatch',
  'task.heartbeat',
  'task.comment',
  'task.observe',
  'task.handback',
];
const TASK = 'task-1';
const refusal = (code: string): Response =>
  Response.json({ refused: true, code, names: [], fixes: [] }, { status: 429 });
const busy = (): Response => refusal('QUOTA_EXCEEDED');
/** The answer a proxy gives when the API's own, already committed, is lost. */
const lost = (): Response => new Response(null, { status: 503 });

interface Sent {
  readonly verb: string;
  readonly operationId: string;
}

/** What happens to the `nth` call of a verb, from 1: refused unjudged, or committed and its answer lost. */
type Fate = (verb: string, nth: number) => 'busy' | 'lost' | 'expired' | 'settled' | undefined;

/** Each verb's detail as the API answers it now, from what its register holds. */
const detailsOf = (
  committed: (verb: string) => number,
  approved: boolean,
): Readonly<Record<string, () => unknown>> => ({
  'task.queue': () => ({
    queue:
      approved && committed('task.pickup') === 0
        ? [
            {
              taskId: TASK,
              proposedByActorId: 'agent-1',
              purpose: 'synthetic_comment',
              reservationId: 'reservation-1',
            },
          ]
        : [],
  }),
  // The revision moves with each proposal, as an edit by anyone would move it.
  'task.read': () => ({ task: { revision: 1 + committed('task.propose') } }),
  'task.propose': () => ({ version: 1, gateId: `gate-${committed('task.propose') + 1}` }),
  'task.pickup': () => ({
    leaseId: 'lease-1',
    fence: 1,
    attemptId: '00000000-0000-4000-8000-0000000000c1',
    credential: 'work-credential',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  }),
  'task.comment': () => ({ commentId: `comment-${committed('task.comment') + 1}` }),
});

/** The first call of `verb` commits and its answer is lost; the second is refused unjudged. */
const lostThenBusy =
  (lostVerb: string): Fate =>
  (verb, nth) =>
    verb === lostVerb ? ({ 1: 'lost', 2: 'busy' } as const)[nth] : undefined;

/** The fake API, its register, and everything sent to it. */
function api(fate: Fate, approved = true) {
  const sent: Sent[] = [];
  /** Each write once: its operation id and the answer it replays. */
  const register = new Map<string, unknown>();
  const committed = (verb: string): number =>
    [...register.keys()].filter((key) => key.startsWith(`${verb} `)).length;
  const details = detailsOf(committed, approved);
  const transport: Transport = async (path, body) => {
    const verb = VERBS.find((one) => path.endsWith(pathOf(one))) ?? path;
    const { operationId } = JSON.parse(body) as { operationId: string };
    sent.push({ verb, operationId });
    const met = fate(verb, sent.filter((one) => one.verb === verb).length);
    if (met === 'busy') return await Promise.resolve(busy());
    if (met === 'expired') return refusal('AUTH_SESSION_EXPIRED');
    if (met === 'settled') return refusal('SCOPE_NOT_GRANTED');
    if (verb === 'session.capabilities') {
      return Response.json({ agentActorId: 'agent-1', purposeScope: { id: TASK } });
    }
    const key = `${verb} ${operationId}`;
    if (!register.has(key)) register.set(key, details[verb]?.() ?? {});
    return met === 'lost' ? lost() : Response.json({ detail: register.get(key) });
  };
  const ids = (verb: string): string[] =>
    sent.filter((one) => one.verb === verb).map((one) => one.operationId);
  return { sent, transport, committed, ids };
}

/** A worker on `transport`, counting its provider calls. */
function workerOn(transport: Transport) {
  const calls = { provider: 0 };
  const worker = createWorker({
    transport,
    businessKey: 'alpha',
    credential: 'made-up-bearer',
    delegation: 'made-up-delegation',
    reporter: SYNTHETIC_USAGE,
    runner: COMPUTES_NOTHING,
    provider: {
      call: () => {
        calls.provider += 1;
        return Promise.resolve();
      },
    },
  });
  return { worker, calls };
}

const REFUSED = { refused: { code: 'QUOTA_EXCEEDED', names: [] } };

describe('work the API was too busy to look at is finished by a later pass', () => {
  it.each([
    ['the pickup', 'task.pickup', 1],
    ['the dispatch', 'task.dispatch', 1],
    ['the provider start', 'task.heartbeat', 1],
    ['the dispatch after the provider answered', 'task.dispatch', 2],
    ['the comment', 'task.comment', 1],
    ['the observation', 'task.observe', 1],
  ])('%s refused once: one provider call, one comment', async (_step, refusedVerb, at) => {
    const fake = api((verb, nth) => (verb === refusedVerb && nth === at ? 'busy' : undefined));
    const { worker, calls } = workerOn(fake.transport);
    expect(await worker.applyOnce(TASK)).toStrictEqual(REFUSED);
    expect(await worker.applyOnce(TASK)).toHaveProperty('applied.commentId', 'comment-1');
    expect(calls.provider).toBe(1);
    expect(fake.committed('task.comment')).toBe(1);
    expect(fake.committed('task.pickup')).toBe(1);
  });

  it('a pickup whose answer was lost, then refused, is asked again under its first id', async () => {
    const fake = api(lostThenBusy('task.pickup'));
    const { worker, calls } = workerOn(fake.transport);
    expect(await worker.applyOnce(TASK)).toStrictEqual({ fault: { status: 503 } });
    expect(await worker.applyOnce(TASK)).toStrictEqual(REFUSED);
    expect(await worker.applyOnce(TASK)).toHaveProperty('applied');
    expect(fake.ids('task.pickup')).toHaveLength(3);
    expect(new Set(fake.ids('task.pickup')).size).toBe(1);
    expect(calls.provider).toBe(1);
  });
});

describe('what else leaves the work held, and what ends it', () => {
  it('a sign-in that ran out after the provider answered keeps the answer too', async () => {
    const fake = api((verb, nth) => (verb === 'task.comment' && nth === 1 ? 'expired' : undefined));
    const { worker, calls } = workerOn(fake.transport);
    expect(await worker.applyOnce(TASK)).toHaveProperty('refused.code', 'AUTH_SESSION_EXPIRED');
    expect(await worker.applyOnce(TASK)).toHaveProperty('applied');
    expect(calls.provider).toBe(1);
  });

  it('a refusal that settled the work still ends it', async () => {
    const fake = api((verb) => (verb === 'task.comment' ? 'settled' : undefined));
    const { worker, calls } = workerOn(fake.transport);
    expect(await worker.applyOnce(TASK)).toHaveProperty('refused.code', 'SCOPE_NOT_GRANTED');
    // Nothing is held any more: the next pass looks in the queue and sends nothing else.
    const before = fake.sent.length;
    expect(await worker.applyOnce(TASK)).toStrictEqual({ idle: { taskId: TASK } });
    expect(fake.sent.slice(before).map((one) => one.verb)).toStrictEqual(['task.queue']);
    expect(calls.provider).toBe(1);
  });
});

describe('a proposal the API was too busy to look at', () => {
  it('saved, its answer lost and the next try refused, is still one proposal', async () => {
    const fake = api(lostThenBusy('task.propose'), false);
    const { worker } = workerOn(fake.transport);
    expect(await worker.proposeOnce()).toStrictEqual({ fault: { status: 503 } });
    expect(await worker.proposeOnce()).toStrictEqual(REFUSED);
    expect(await worker.proposeOnce()).toHaveProperty('proposed.gateId', 'gate-1');
    expect(new Set(fake.ids('task.propose')).size).toBe(1);
    expect(fake.committed('task.propose')).toBe(1);
  });

  it('a restarted worker whose queue read is refused does not propose over its approved one', async () => {
    const fake = api((verb, nth) => (verb === 'task.queue' && nth === 1 ? 'busy' : undefined));
    const { worker } = workerOn(fake.transport);
    expect(await worker.proposeOnce()).toStrictEqual(REFUSED);
    expect(await worker.proposeOnce()).toStrictEqual({ queued: { taskId: TASK } });
    expect(fake.ids('task.propose')).toStrictEqual([]);
  });
});
