// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Final stop and sweep take the unsent call in both orders on separate connections, then exact held money stays unchanged through another sweep.
import { expect, it as vitestIt } from 'vitest';
import type { Database } from '../../packages/core-records/src/index.ts';
import { reserveModelCall, sweepModelCalls } from '../../packages/core-custody/src/index.ts';
import { liveWork, racer, type Work } from '../runtime/schedules-harness.ts';
import {
  broker,
  caller,
  noDatabase,
  requestFor,
  s,
  stepOf,
  useBrokerWorld,
} from './broker-world.ts';
import { calls } from './give-back-world.ts';
import { ended, finalAsk, money, pausedAfter } from './final-budget-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useBrokerWorld('finalsweep');

async function runOrder(
  first: 'stop' | 'sweep',
  admission: ReturnType<typeof pausedAfter>,
  terminal: ReturnType<typeof pausedAfter>,
  sweeping: ReturnType<typeof pausedAfter>,
  sweeper: Database,
): Promise<void> {
  if (first === 'sweep') {
    const pendingSweep = sweeper.withBusiness(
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
}

async function waitUntilExpired(work: Work): Promise<void> {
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
      await waitUntilExpired(work);
      pendingSweep = runOrder(first, admission, terminal, sweeping, sweeper);
      await pendingSweep;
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
