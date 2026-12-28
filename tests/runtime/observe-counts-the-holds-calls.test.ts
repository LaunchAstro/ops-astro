// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: an observation closes a hold at the attempt's cost plus its settled model calls, keeps it whole for an open call, and takes the envelope before the lease so a hand-back on the same lease cannot deadlock it
//
// An observation closes its reservation as the classifier would (RUNTIME.md,
// "The model call's ledger"): the hold's settled model calls are part of what
// it spent, and a call sent and never settled keeps the whole hold for a person.
// Before this, `settleAtObserved` priced the attempt alone, so a settled call's
// spend vanished from the envelope and the cap (#832).
//
// And the observation takes the envelope before the lease, in the contract's
// order, so it cannot deadlock against a hand-back that holds the envelope and
// waits on the lease (#834). The race runs on separate backends, with a third
// connection holding the reservation so each side is parked where the cycle
// forms.

import { randomUUID } from 'node:crypto';
import { expect, it as vitestIt } from 'vitest';
import {
  appliedDetail,
  asAgent,
  codeOf,
  handbackBody,
  holdRows,
  racer,
  rows,
  scalar,
} from './schedules-harness.ts';
import { PRICED, t2dHarness, type Work } from './t2d-harness.ts';
import type { Database } from '../../packages/core-records/src/tenancy/database.ts';
import { call, gated, noDatabase, s, useBrokerWorld, world } from '../broker/broker-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;

useBrokerWorld('obscalls');

const { work, applied, observeOf, money } = t2dHarness(() => s);

const pause = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** Poll `ready` every 25 ms, by default at most 400 times: a schedule the test waits on. */
const until = async (ready: () => Promise<boolean>, tries = 400): Promise<void> => {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    // Polling is sequential by definition.
    // eslint-disable-next-line no-await-in-loop
    if (await ready()) return;
    // eslint-disable-next-line no-await-in-loop
    await pause(25);
  }
};

/** What the synthetic comment is priced at (`PRICED`, the price book). */
const COMMENT_COST = 1_800;

const callsOn = async (w: Work): Promise<{ settled: number; states: string[] }> => {
  const found = await rows<{ state: string; actual: string | null }>(
    s,
    `select state, actual_minor::text as actual from public.model_calls
      where business_id = $1 and reservation_id = $2 order by accepted_at, id`,
    [s.business, w.decision['reservationId']],
  );
  return {
    settled: found.reduce((sum, one) => sum + Number(one.actual ?? 0), 0),
    states: found.map((one) => one.state),
  };
};

const settledCall = async (): Promise<Work> => {
  const w = await work();
  world.provider.mode('answer');
  const result = await call(w);
  if (!result.ok) throw new Error(`the priced replay call was refused ${result.code}`);
  return w;
};

it("an observation's settlement counts the hold's settled model calls", async () => {
  const w = await settledCall();
  const calls = await callsOn(w);
  expect(calls.states).toStrictEqual(['settled']);
  expect(calls.settled).toBeGreaterThan(0);
  await applied(w);

  const observed = appliedDetail(await observeOf(w, { usage: PRICED }), 'task.observe');

  const spent = COMMENT_COST + calls.settled;
  expect(observed['settlement']).toMatchObject({ state: 'settled', spentMinor: spent });
  expect(await money(w)).toMatchObject({
    state: 'actual',
    actual: String(spent),
    attempt_state: 'settled',
    attempt_actual: String(COMMENT_COST),
    envelope_held: '0',
    envelope_actual: String(spent),
  });
});

/**
 * The observation kept the hold whole for a person: refused BUDGET_UNAVAILABLE with the retained
 * liability (T2d's over-the-hold answer), in words that name the open call as the reason.
 */
const keptWhole = (observed: Awaited<ReturnType<typeof observeOf>>): void => {
  expect(codeOf(observed)).toBe('BUDGET_UNAVAILABLE');
  expect(JSON.stringify(observed)).toContain('sent and never settled');
};

/** The stop's one recorded outcome for the attempt (`run_outcomes`). */
const outcomeOf = async (w: Work) =>
  await rows<{ outcome: string; end_code: string }>(
    s,
    `select outcome, end_code from public.run_outcomes where business_id = $1 and attempt_id = $2`,
    [s.business, w.attemptId],
  );

/**
 * The effect, then the cut: the call is held in flight while the effect applies, and is cut when
 * it goes out. A call reserved after the effect is refused, never cut. Answers the money before
 * the cut.
 */
const cutAfterTheEffect = async (w: Work): Promise<Awaited<ReturnType<typeof money>>> => {
  world.provider.mode('answer');
  const custody = gated();
  const inFlight = call(w, {}, custody.broker);
  try {
    await until(async () => (await callsOn(w)).states.join() === 'dispatched');
    await applied(w);
    const unspent = await money(w);
    world.provider.mode('cut');
    return unspent;
  } finally {
    custody.open();
    await inFlight;
    world.provider.mode('answer');
  }
};

// B2's order (register 87): the effect, then the cut, then the agent. A cut call's unknown
// settlement ends the attempt and retires its delegation in the same transaction
// (`broker-settle.ts:269-271`, `broker-stop.ts:104-115`; docs/current-decisions.md:79-81), so
// the agent's observation never reaches the hold. Removed for that rule: the BUDGET_UNAVAILABLE
// "sent and never settled" answer, the retained refusal's costMinor and the second observation's
// "never settled" answer. The hold kept whole, the call held unknown and the money are kept.
it('a model call lost mid-flight keeps the whole hold, and the agent cannot observe it', async () => {
  const w = await work();
  const unspent = await cutAfterTheEffect(w);
  expect((await callsOn(w)).states).toStrictEqual(['liability_unknown']);
  expect(await outcomeOf(w)).toEqual([
    { outcome: 'unknown_provider_outcome', end_code: 'LIABILITY_UNKNOWN' },
  ]);
  const before = await money(w);
  expect(before).toMatchObject({ state: 'held', held: unspent?.['held'], actual: null });

  expect(codeOf(await observeOf(w, { usage: PRICED }))).toBe('DELEGATION_NOT_LIVE');

  expect(await money(w)).toStrictEqual(before);
  expect(before).toMatchObject({
    attempt_state: 'liability_unknown',
    envelope_held: unspent?.['envelope_held'],
    envelope_actual: unspent?.['envelope_actual'],
  });
});

it('a model call still with the provider keeps the whole hold at observation', async () => {
  const w = await work();
  world.provider.mode('answer');
  const custody = gated();
  const inFlight = call(w, {}, custody.broker);
  try {
    await until(async () => (await callsOn(w)).states.join() === 'dispatched');
    expect((await callsOn(w)).states).toStrictEqual(['dispatched']);
    await applied(w);
    const before = await money(w);

    const observed = await observeOf(w, { usage: PRICED });

    keptWhole(observed);
    expect(await money(w)).toMatchObject({
      state: 'held',
      attempt_state: 'liability_unknown',
      envelope_held: before?.['envelope_held'],
      envelope_actual: before?.['envelope_actual'],
    });
  } finally {
    custody.open();
    await inFlight;
  }
});

/** Backends waiting on any lock in this database. */
const waiting = async (): Promise<number> =>
  await scalar(
    s,
    `select count(*)::text as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`,
    [],
  );

const observeOn = async (w: Work, database: Database): Promise<unknown> =>
  await asAgent(
    s,
    {
      operationId: randomUUID(),
      leaseId: w.picked['leaseId'],
      fence: w.picked['fence'],
      command: 'task.observe',
      attemptId: w.attemptId,
      usage: PRICED,
    },
    w.credential,
    database,
  ).catch((error: unknown) => error);

/**
 * Deadlocks PostgreSQL has broken in this database. The command entry retries a 40P01 victim
 * once (`register-store.ts`), so the outcomes alone can hide one; the server's own count cannot.
 * A backend reports it when it exits, so the racers are closed before it is read.
 */
const deadlocks = async (): Promise<number> =>
  await scalar(
    s,
    `select deadlocks::text as n from pg_stat_database where datname = current_database()`,
    [],
  );

it('an observation and a hand-back on one lease finish without a deadlock, the cost counted once', async () => {
  const w = await work();
  await applied(w);
  // A third connection holds the reservation: the observation parks on it holding the step and
  // the lease, and the hand-back parks behind whichever of the envelope or lease is taken.
  const before = await deadlocks();
  const holder = await holdRows(s, 'reservations', [String(w.decision['reservationId'])]);
  const [observing, handing] = [racer(s), racer(s)];
  let observed: unknown;
  let handedBack: unknown;
  try {
    const observation = observeOn(w, observing);
    await until(async () => (await waiting()) >= 1);
    const handback = asAgent(s, handbackBody(w.picked), w.credential, handing).catch(
      (error: unknown) => error,
    );
    await until(async () => (await waiting()) >= 2);
    expect(await waiting()).toBe(2);

    await holder.release();
    [observed, handedBack] = await Promise.all([observation, handback]);
  } finally {
    await observing.close();
    await handing.close();
  }

  await until(async () => (await deadlocks()) > before, 120);
  expect(await deadlocks()).toBe(before);
  expect(appliedDetail(observed as never, 'task.observe')['settlement']).toMatchObject({
    state: 'settled',
    spentMinor: COMMENT_COST,
  });
  // Both operations committed: the hand-back's report is there, not only the observation's money.
  const handed = appliedDetail(handedBack as never, 'task.handback');
  const reports = await rows(
    s,
    `select 1 from public.handback_reports where business_id = $1 and lease_id = $2`,
    [s.business, w.picked['leaseId']],
  );
  expect(handed).toBeDefined();
  expect(reports).toHaveLength(1);
  expect(await money(w)).toMatchObject({
    state: 'actual',
    actual: String(COMMENT_COST),
    envelope_actual: String(COMMENT_COST),
  });
});
