// SPDX-License-Identifier: AGPL-3.0-only
//
// #3782, the site runner's claims when the API faults, with the API's answers
// scripted. A renewal ends a claim only when the lease itself is refused. A
// hand-back with no answer is sent again on the next pass, the same operation
// under the same credential, and no more once it is answered. A pickup that
// throws leaves the claims already taken in that pass to run.

import { expect, it } from 'vitest';
import {
  queueClaims,
  SITE_PURPOSE,
  type AgentCall,
  type Answer,
} from '../../apps/site-runner/claims.ts';
import type { BusinessId, Database } from '../../packages/core-records/src/index.ts';

interface Sent {
  readonly verb: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly pickup: string | undefined;
}

type Reply = Answer | 'throws';

const FAULT: Answer = { fault: true };
const APPLIED: Answer = { detail: {} };

/** A database whose every task has one correction the runner can run. */
const db = {
  withBusiness: async (business: string, run: (tx: unknown) => Promise<unknown>) =>
    await run({ businessId: business, query: async () => await Promise.resolve([{ id: 'c' }]) }),
} as unknown as Database;

/** Claims over a queue of `reservations`; each other verb is answered from its script in turn, else applied. */
function scripted(reservations: string[], script: Record<string, (Reply | undefined)[]>) {
  const sent: Sent[] = [];
  const call: AgentCall = async (verb, body, pickup) => {
    sent.push({ verb, body, pickup });
    if (verb === 'task.queue') {
      const queue = reservations.map((reservationId) => ({
        reservationId,
        taskId: `task of ${reservationId}`,
        purpose: SITE_PURPOSE,
      }));
      return await Promise.resolve({ detail: { queue } });
    }
    const reply = script[verb]?.shift();
    if (reply === 'throws') throw new Error('the connection was closed');
    if (reply !== undefined) return reply;
    if (verb !== 'task.pickup') return APPLIED;
    const reservation = String(body['reservationId']);
    reservations.splice(reservations.indexOf(reservation), 1);
    const lease = { leaseId: `lease of ${reservation}`, fence: 1 };
    return { detail: { ...lease, credential: `key of ${reservation}`, holderActorId: 'runner' } };
  };
  const claims = queueClaims(call, db, 'business' as BusinessId);
  const handBacks = (): Sent[] => sent.filter(({ verb }) => verb === 'task.handback');
  return { claims, handBacks };
}

async function firstOf(claims: ReturnType<typeof queueClaims>) {
  const [claim] = await claims.take();
  if (claim === undefined) throw new Error('nothing was taken');
  return claim;
}

it.each<[string, Reply, string]>([
  ['renewed', APPLIED, 'held'],
  ['a server fault', FAULT, 'unknown'],
  ['a call that threw', 'throws', 'unknown'],
  ['a quota used up', { refused: 'AGENT_QUOTA_EXCEEDED' }, 'unknown'],
  ['an expired lease', { refused: 'LEASE_EXPIRED' }, 'lost'],
  ["another's lease", { refused: 'LEASE_NOT_OWNED' }, 'lost'],
  ['a delegation withdrawn', { refused: 'DELEGATION_NOT_LIVE' }, 'lost'],
])('a renewal answered with %s reads as it says', async (_case, reply, beat) => {
  const { claims } = scripted(['one'], { 'task.heartbeat': [reply] });
  expect(await claims.beat(await firstOf(claims))).toBe(beat);
});

it.each<[string, Reply]>([
  ['a server fault', FAULT],
  ['a call that threw', 'throws'],
  ['a quota used up', { refused: 'AGENT_QUOTA_EXCEEDED' }],
])('a hand-back met by %s is sent again on the next pass, once', async (_case, reply) => {
  const { claims, handBacks } = scripted(['one'], { 'task.handback': [reply] });
  await claims.release(await firstOf(claims), 'live');
  expect(handBacks()).toHaveLength(1);

  expect(await claims.take()).toStrictEqual([]);
  const [first, second] = handBacks();
  expect(second).toStrictEqual(first);
  expect(first).toMatchObject({ body: { outcome: 'completed' }, pickup: 'key of one' });
  expect(first?.body['operationId']).toBeTypeOf('string');

  await claims.take();
  expect(handBacks()).toHaveLength(2);
});

it('a hand-back that is refused has been answered, and is not sent again', async () => {
  const { claims, handBacks } = scripted(['one'], {
    'task.handback': [{ refused: 'LEASE_EXPIRED' }],
  });
  await claims.release(await firstOf(claims), 'live');
  await claims.take();
  expect(handBacks()).toHaveLength(1);
});

it('a pickup that throws leaves the claim already taken to run, and the next pass takes the rest', async () => {
  const { claims } = scripted(['one', 'two'], { 'task.pickup': [undefined, 'throws'] });
  const taken = async (): Promise<string[]> => (await claims.take()).map(({ taskId }) => taskId);
  expect(await taken()).toStrictEqual(['task of one']);
  expect(await taken()).toStrictEqual(['task of two']);
});

it('a pass whose first pickup throws fails, and the next one takes the work', async () => {
  const { claims } = scripted(['one'], { 'task.pickup': ['throws'] });
  await expect(claims.take()).rejects.toThrow('the connection was closed');
  expect(await claims.take()).toHaveLength(1);
});
