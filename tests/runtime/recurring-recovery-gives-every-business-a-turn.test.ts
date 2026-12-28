// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #841: a business whose recovery fails keeps its held money and lease whole, and the next business still recovers on every tick.
//
// The recurring reconciliation pass (`passDeployment` in
// `apps/api/recovery-entry.ts`) recovers every configured business on every
// tick, whatever happens to the businesses before it (#841, #1615). Real held
// money sits on expired leases in two businesses of one installation. Business
// A's transaction does its real work and then fails, so "nothing half
// released" is about writes that were made and undone, not writes never tried.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { passDeployment, registerEffectLookup } from '../../apps/api/recovery-entry.ts';
import type { BusinessId, Database, TenantQuery } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { openSchedules, rows, type Schedules } from './schedules-harness.ts';
import { MAXIMUM, t2dHarness, type Work } from './t2d-harness.ts';
import { openSecond, t3bHarness } from './t3b-harness.ts';

const noDatabase = databaseUrlFromEnvironment() === undefined;
let s: Schedules;
let other: Schedules;
const alpha = t3bHarness(() => s);
const bravo = t3bHarness(() => other);

beforeAll(async () => {
  if (noDatabase) return;
  s = await openSchedules('recurringturns', 1_000_000);
  other = await openSecond(s, `recurring-${randomUUID().slice(0, 8)}`);
}, 180_000);

afterAll(async () => {
  await s?.db.drop();
});

/**
 * A lost worker's work, recovered once: its lease and hold are ended, and the
 * step comes back on one new hold of the same amount (`recordDrop`), so the
 * envelope holds that amount again, not nothing and not twice.
 */
const RECOVERED = {
  state: 'abandoned',
  attempt_state: 'dropped',
  envelope_held: String(MAXIMUM),
  lease_state: 'expired',
};
const ONCE = [
  { state: 'abandoned', attempt: 'dropped' },
  { state: 'held', attempt: 'reserved' },
];

/** Every hold on the work's task, the ended ones first, as plain values. */
const holdsOf = async (on: Schedules, work: Work) =>
  Array.from(
    await rows<{ readonly state: string; readonly attempt: string }>(
      on,
      `select res.state, att.state as attempt
         from public.reservations res
         join public.attempts att on att.business_id = res.business_id and att.reservation_id = res.id
         join public.task_envelopes env on env.business_id = res.business_id and env.id = res.envelope_id
        where res.business_id = $1 and env.task_id = $2 order by res.state, res.id`,
      [on.business, work.taskId],
    ),
    ({ state, attempt }) => ({ state, attempt }),
  );

/**
 * The real database, except that A's `nth` transaction of a tick does its
 * work and then fails, so everything it wrote rolls back.
 */
function failingLate(nth: number) {
  let opened = 0;
  const undone: unknown[] = [];
  const database = {
    withBusiness: async <T>(businessId: BusinessId, run: (tx: TenantQuery) => Promise<T>) =>
      await s.db.app.withBusiness(businessId, async (tx) => {
        const done = await run(tx);
        if (businessId !== s.business) return done;
        opened += 1;
        if (opened !== nth) return done;
        undone.push(done);
        throw new Error('A failed part-way');
      }),
  } as unknown as Database;
  return { database, undone };
}

const tick = async (database: Database) =>
  await passDeployment(
    database,
    async (key) => await Promise.resolve(key === 'alpha' ? s.business : other.business),
    ['alpha', 'bravo'],
    registerEffectLookup,
  );

it.skipIf(noDatabase)(
  'the second business recovers on every tick while the first keeps failing, whose hold and lease stay whole',
  async () => {
    const stuck = await alpha.work();
    await alpha.expire(stuck);
    const before = await alpha.snapshot();
    expect(await alpha.money(stuck)).toMatchObject({ state: 'held', lease_state: 'live' });

    for (let at = 1; at <= 3; at += 1) {
      // eslint-disable-next-line no-await-in-loop -- one tick after another, as the interval runs them
      const lost = await bravo.work();
      // eslint-disable-next-line no-await-in-loop
      await bravo.expire(lost);
      const failing = failingLate(1);
      // eslint-disable-next-line no-await-in-loop
      const outcome = await tick(failing.database);
      // A's sweep really released the hold inside the transaction that then failed.
      expect(failing.undone).toMatchObject([[{ released: true, state: 'abandoned' }]]);
      expect(outcome, `tick ${String(at)}`).toMatchObject({
        ok: false,
        failures: [{ key: 'alpha', problem: expect.stringContaining('A failed part-way') }],
        businesses: [{ key: 'bravo', classified: [{ released: true, state: 'abandoned' }] }],
      });
      // eslint-disable-next-line no-await-in-loop
      expect(await bravo.money(lost), `tick ${String(at)}`).toMatchObject(RECOVERED);
      // eslint-disable-next-line no-await-in-loop
      expect(await holdsOf(other, lost), `tick ${String(at)}`).toStrictEqual(ONCE);
      // eslint-disable-next-line no-await-in-loop
      expect(await alpha.snapshot(), 'the failing business is half released').toStrictEqual(before);
    }

    // Its next good tick recovers it once, whole.
    expect(await tick(s.db.app)).toMatchObject({ ok: true });
    expect(await alpha.money(stuck)).toMatchObject(RECOVERED);
    expect(await holdsOf(s, stuck)).toStrictEqual(ONCE);
  },
);

it.skipIf(noDatabase)(
  'a failure in a later phase keeps the phases before it whole and undoes its own',
  async () => {
    // Applied once by a worker that is gone: the sweep holds it unknown, the register settles it.
    const gone = await alpha.work();
    await t2dHarness(() => s).applied(gone);
    await alpha.expire(gone);
    const lost = await bravo.work();
    await bravo.expire(lost);

    // Sweep, replay, then the register's answer, which fails after settling.
    const failing = failingLate(3);
    expect(await tick(failing.database)).toMatchObject({
      ok: false,
      failures: [{ key: 'alpha', problem: expect.stringContaining('reconcile') }],
      businesses: [{ key: 'bravo' }],
    });
    expect(failing.undone).toMatchObject([[{ answer: 'present' }]]);
    expect(await alpha.money(gone)).toMatchObject({
      state: 'held',
      attempt_state: 'liability_unknown',
      lease_state: 'expired',
      envelope_actual: '0',
    });
    expect(await bravo.money(lost)).toMatchObject(RECOVERED);
    expect(await holdsOf(other, lost)).toStrictEqual(ONCE);

    expect(await tick(s.db.app)).toMatchObject({ ok: true });
    expect(await alpha.money(gone)).toMatchObject({ state: 'actual', attempt_state: 'settled' });
    expect(await alpha.effects(gone)).toBe(1);
  },
);
