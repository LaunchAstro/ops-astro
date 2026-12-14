// SPDX-License-Identifier: AGPL-3.0-only
//
// A dispatch may name `deadlineAt`, the epoch ms its caller's lease lets the call
// run to. Custody's own process sends nothing once it has passed, so a call that
// waited anywhere on its way out never starts after its lease, and it cuts the
// call's own timeout to it, so none is still running then.

import { afterAll, beforeAll, expect, it } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { openCustodyWorld, type CustodyWorld } from './custody-world.ts';

let world: CustodyWorld;

function dispatch(
  deadlineAt: unknown,
  request = world.request(),
  admit?: Parameters<CustodyWorld['custody']['dispatch']>[3],
): ReturnType<CustodyWorld['custody']['dispatch']> {
  return Reflect.apply(world.custody.dispatch, world.custody, [
    'replay_key',
    request,
    undefined,
    admit,
    undefined,
    deadlineAt,
  ]) as ReturnType<CustodyWorld['custody']['dispatch']>;
}

beforeAll(async () => {
  world = await openCustodyWorld();
});

afterAll(async () => {
  await world?.close();
});

it('a call that reaches custody after its lease is refused and reaches no provider', async () => {
  world.provider.mode('answer');
  const before = world.provider.seen.length;
  const outcome = await dispatch(Date.now() - 1);
  expect({ outcome, sent: world.provider.seen.length - before }).toEqual({
    outcome: { kind: 'refused', started: false, code: 'SEND_LAPSED' },
    sent: 0,
  });
});

it('a call whose lease ends before its timeout is cut at the lease', async () => {
  world.provider.mode('slow');
  const started = Date.now();
  const outcome = await dispatch(started + 500, world.request({ timeoutMs: 9_000 }));
  expect(outcome).toMatchObject({ kind: 'answered', outbound: { ok: false, fault: 'timeout' } });
  expect(Date.now() - started).toBeLessThan(3_000);
});

it('a call inside its lease is sent and answered', async () => {
  world.provider.mode('answer');
  const outcome = await dispatch(Date.now() + 60_000);
  expect(outcome).toMatchObject({ kind: 'answered', outbound: { ok: true } });
});

it('a lease that expires while admission waits sends nothing after admission', async () => {
  world.provider.mode('answer');
  const before = world.provider.seen.length;
  const deadlineAt = Date.now() + 100;
  const outcome = await dispatch(deadlineAt, world.request(), async () => {
    await delay(Math.max(0, deadlineAt - Date.now()) + 50);
    return { go: async () => await Promise.resolve(true), end: () => {} };
  });
  expect(outcome).toMatchObject({ kind: 'refused', code: 'SEND_LAPSED' });
  expect(world.provider.seen.length).toBe(before);
});

it.each([
  ['text', '1'],
  ['not a number', Number.NaN],
  ['null', null],
  ['infinite', Number.POSITIVE_INFINITY],
  ['fractional', Date.now() + 10000.5],
])('a lease end given as %s is refused as malformed', async (_case, deadlineAt) => {
  const outcome = await dispatch(deadlineAt);
  expect(outcome).toEqual({ kind: 'refused', started: false, code: 'CUSTODY_REQUEST_MALFORMED' });
});

it('custody ends a gated wait at its deadline and sends nothing when go arrives later', async () => {
  world.provider.mode('answer');
  const before = world.provider.seen.length;
  let ended = false;
  const outcome = await dispatch(
    Date.now() + 200,
    world.request(),
    async () =>
      await Promise.resolve({
        go: async () => {
          await delay(500);
          return true;
        },
        end: () => {
          ended = true;
        },
      }),
  );
  expect({ outcome, sent: world.provider.seen.length - before, ended }).toEqual({
    outcome: { kind: 'refused', started: false, code: 'SEND_LAPSED' },
    sent: 0,
    ended: true,
  });
});
