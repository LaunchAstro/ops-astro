// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it as vitestIt } from 'vitest';
import { catalogue, REPLAY_COMPOSE } from '../../packages/core-connectors/src/index.ts';
import {
  callModel,
  reserveModelCall,
  sweepModelCalls,
} from '../../packages/core-custody/src/index.ts';
import { codeOf, liveWork, racer, seedSchedules, type Work } from '../runtime/schedules-harness.ts';
import {
  broker,
  call,
  caller,
  gated,
  noDatabase,
  requestFor,
  s,
  stepOf,
  useBrokerWorld,
} from './broker-world.ts';
import { pickupOf, spentWhole } from '../runtime/resume-sizing-world.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { observedRefusal } from '../../packages/core-runtime/src/budget-stop.ts';
import { calls, dispatched, heldAtEnvelope, resumeOnceBlocked } from './give-back-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useBrokerWorld('finalaccounting');

/** A never-topped-up control; real top-up history is covered separately. */
async function finalAsk(work: Work): Promise<void> {
  for (const number of [1, 2, 3]) {
    // eslint-disable-next-line no-await-in-loop
    await s.db.admin.execute(
      `insert into public.budget_asks
       (business_id,id,run_id,reservation_id,lease_id,decision_id,ask_number,kind,ceiling_minor,spent_minor,currency)
       select $1,$2,r.run_id,r.id,$3,$4,$5,$6,r.held_minor,0,'AUD'
         from public.reservations r where r.business_id=$1 and r.id=$7`,
      [
        s.business,
        randomUUID(),
        work.picked['leaseId'],
        work.decision['decisionId'],
        number,
        number === 3 ? 'consolidated' : 'stop',
        work.decision['reservationId'],
      ],
    );
  }
}

async function money(work: Work) {
  const [row] = await s.db.admin.execute(
    `select r.state, r.classified_cause as cause, e.held_minor::int as held,
            e.actual_minor::int as actual, run.state as run,
            (select count(*)::int from public.budget_asks a where a.run_id=run.id) as asks,
            (select count(*)::int from public.run_outcomes o where o.planned_run_id=run.id) as outcomes
       from public.reservations r
       join public.task_envelopes e on e.business_id=r.business_id and e.id=r.envelope_id
       join public.planned_runs run on run.business_id=r.business_id and run.id=r.run_id
      where r.business_id=$1 and r.id=$2`,
    [s.business, work.decision['reservationId']],
  );
  return row;
}

const ended = (actual: number) => ({
  state: 'abandoned',
  cause: 'budget_stop_ended',
  held: 0,
  actual,
  run: 'cancelled',
  asks: 3,
  outcomes: 1,
});

it('a final stop releases an unsent call in the same transaction and a later sweep returns nothing twice', async () => {
  const work = await liveWork(s, 'final stop unsent', 900);
  await stepOf(work);
  const reserved = await s.db.app.withBusiness(
    s.business,
    async (tx) => await reserveModelCall(tx, caller(work), requestFor(work), broker),
  );
  expect(reserved.ok).toBe(true);
  await finalAsk(work);
  expect(await call(work)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
  expect(await money(work)).toEqual(ended(0));
  expect(await calls(work)).toMatchObject([{ state: 'released' }]);
  for (const pass of [1, 2]) {
    // eslint-disable-next-line no-await-in-loop
    await s.db.app.withBusiness(s.business, async (tx) => await sweepModelCalls(tx));
    // eslint-disable-next-line no-await-in-loop
    expect(await money(work), `sweep ${pass}`).toEqual(ended(0));
  }
  expect(await calls(work)).toMatchObject([{ state: 'released' }]);
});

it('a final stop counts a dispatched call at its maximum then its real answer gives back once', async () => {
  const work = await liveWork(s, 'final stop before answer', 900);
  const waiting = gated();
  const pending = call(work, {}, waiting.broker);
  try {
    await dispatched(work);
    await finalAsk(work);
    expect(await call(work)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
    expect(await money(work)).toEqual(ended(500));
  } finally {
    waiting.open();
  }
  expect(await pending).toMatchObject({ ok: false, code: 'LEASE_EXPIRED' });
  expect(await calls(work)).toMatchObject([{ state: 'settled', came_to: '100' }]);
  expect(await money(work)).toEqual(ended(100));
  expect((await call(work)).ok).toBe(false);
  expect(await money(work)).toEqual(ended(100));
});

it('a final stop behind real settlement reads its actual spend after the envelope wait', async () => {
  const work = await liveWork(s, 'final stop after settlement', 900);
  await stepOf(work);
  await finalAsk(work);
  const settling = heldAtEnvelope(s);
  const pending = callModel(settling.on.db.app, s.business, caller(work), requestFor(work), broker);
  const expensive = { ...REPLAY_COMPOSE, key: 'model.replay_final', maximumMinor: 900 };
  const stopping = { ...broker, operations: catalogue([expensive]) };
  try {
    await settling.reached;
    const stopped = call(work, { operation: expensive.key }, stopping);
    expect(await resumeOnceBlocked(s, settling.resume)).toBe(true);
    expect(await pending).toMatchObject({ ok: true });
    expect(await stopped).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
    expect(await money(work)).toEqual(ended(100));
  } finally {
    settling.resume();
    await pending;
    await settling.close();
  }
});

it('a final spent-hold pickup preserves classified money and repeated pickup raises no fourth ask', async () => {
  const work = await spentWhole('final pickup');
  await finalAsk(work);
  const before = await money(work);
  expect(codeOf(await pickupOf(work))).toBe('BUDGET_UNAVAILABLE');
  expect(await money(work)).toMatchObject({
    state: 'actual',
    held: 0,
    actual: 500,
    run: 'cancelled',
    asks: 3,
  });
  const after = await money(work);
  expect(before).toMatchObject({ state: 'actual', held: 0, actual: 500 });
  expect(codeOf(await pickupOf(work))).not.toBe('applied');
  expect(await money(work)).toEqual(after);
});

it('a final stop and unresolved-cost lookup leave another business untouched', async () => {
  const foreign = await seedSchedules(s.db, 'final foreign', 100_000);
  const theirs = await liveWork(foreign, 'foreign money remains', 400);
  const work = await liveWork(s, 'local final stop', 400);
  await stepOf(work);
  await finalAsk(work);
  const foreignRows = async () =>
    await s.db.admin.execute(
      `select r.state, e.held_minor::text, e.actual_minor::text, run.state as run,
            (select count(*)::int from public.alerts a where a.business_id=r.business_id) as alerts
       from public.reservations r
       join public.task_envelopes e on e.business_id=r.business_id and e.id=r.envelope_id
       join public.planned_runs run on run.business_id=r.business_id and run.id=r.run_id
      where r.business_id=$1 and r.id=$2`,
      [foreign.business, theirs.decision['reservationId']],
    );
  const before = await foreignRows();
  expect(before).toHaveLength(1);
  expect(
    await callModel(s.db.app, foreign.business, caller(work), requestFor(work), broker),
  ).toMatchObject({ ok: false, code: 'LEASE_NOT_OWNED', callId: null });
  expect(
    await s.db.app.withBusiness(
      foreign.business,
      async (tx) => await observedRefusal(tx, 'held', String(work.decision['reservationId'])),
    ),
  ).toBeNull();
  expect(await call(work)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
  expect(await money(work)).toEqual(ended(0));
  expect(await foreignRows()).toEqual(before);
});

function pausedAfter(marker: string) {
  let reach!: () => void;
  let resume!: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const continued = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return {
    reached,
    resume: () => resume(),
    wrap: (tx: TenantQuery): TenantQuery => ({
      ...tx,
      query: async <Row>(sql: string, parameters?: readonly unknown[]) => {
        const rows = await tx.query<Row>(sql, parameters);
        if (sql.includes(marker)) {
          reach();
          await continued;
        }
        return rows;
      },
    }),
  };
}

it.each(['stop', 'sweep'] as const)(
  'a final stop and sweep on separate connections, %s holds the unsent call first',
  async (first) => {
    const work = await liveWork(s, `final stop sweep ${first}`, 900);
    await stepOf(work);
    expect(
      await s.db.app.withBusiness(
        s.business,
        async (tx) => await reserveModelCall(tx, caller(work), requestFor(work), broker),
      ),
    ).toMatchObject({ ok: true });
    await finalAsk(work);
    await s.db.admin.execute(
      "update public.leases set expires_at=clock_timestamp()+interval '5 seconds' where id=$1",
      [work.picked['leaseId']],
    );
    const sweeper = racer(s);
    const admission = pausedAfter('for update of r');
    const terminal = pausedAfter("update public.leases set state = 'released'");
    const sweeping = pausedAfter('for update of c skip locked');
    const pendingStop = s.db.app.withBusiness(
      s.business,
      async (tx) =>
        await reserveModelCall(
          terminal.wrap(admission.wrap(tx)),
          caller(work),
          requestFor(work),
          broker,
        ),
    );
    let pendingSweep: Promise<unknown> | undefined;
    try {
      await admission.reached;
      await expect
        .poll(
          async () => {
            const [row] = await s.db.admin.execute<{ expired: boolean }>(
              'select expires_at <= clock_timestamp() as expired from public.leases where id=$1',
              [work.picked['leaseId']],
            );
            return row?.expired;
          },
          { timeout: 10_000 },
        )
        .toBe(true);
      if (first === 'sweep') {
        pendingSweep = sweeper.withBusiness(
          s.business,
          async (tx) => await sweepModelCalls(sweeping.wrap(tx)),
        );
        await sweeping.reached;
        admission.resume();
        await expect
          .poll(
            async () => {
              const [row] = await s.db.admin.execute<{ waiting: boolean }>(
                `select exists(select 1 from pg_stat_activity where datname=current_database()
            and wait_event_type='Lock' and query like '%order by id for update%') as waiting`,
              );
              return row?.waiting;
            },
            { timeout: 5_000 },
          )
          .toBe(true);
        sweeping.resume();
        await pendingSweep;
        await terminal.reached;
      } else {
        admission.resume();
        await terminal.reached;
        await sweeper.withBusiness(s.business, async (tx) => await sweepModelCalls(tx));
      }
      terminal.resume();
      expect(await pendingStop).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
      expect(await money(work)).toEqual(ended(0));
      await s.db.app.withBusiness(s.business, async (tx) => await sweepModelCalls(tx));
      expect(await money(work)).toEqual(ended(0));
      expect(await calls(work)).toMatchObject([{ state: 'released' }]);
    } finally {
      admission.resume();
      terminal.resume();
      sweeping.resume();
      await Promise.allSettled([pendingStop, pendingSweep]);
      await sweeper.close();
    }
  },
  30_000,
);
