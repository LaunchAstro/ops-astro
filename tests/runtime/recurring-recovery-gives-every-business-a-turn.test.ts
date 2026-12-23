// SPDX-License-Identifier: AGPL-3.0-only
//
// The recurring reconciliation pass (`passDeployment` in
// `apps/api/recovery-entry.ts`) gives every configured business its turn on
// every tick, whatever happens to the businesses before it (#841, #1615). A
// failure is that business's alone: it is reported by name, its open
// transaction rolls back whole, and its later phases wait for the next tick.
//
// The database cases seed real held money on expired leases in two businesses
// of one installation. Business A's transaction does its real work and then
// fails, so "nothing half released" is about writes that were made and undone,
// not about writes never tried. The others need no database.

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  passDeployment,
  recoverDeployment,
  registerEffectLookup,
  startSweeper,
} from '../../apps/api/recovery-entry.ts';
import type { BusinessId, Database, TenantQuery } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { openSchedules, type Schedules } from './schedules-harness.ts';
import { t2dHarness } from './t2d-harness.ts';
import { openSecond, t3bHarness } from './t3b-harness.ts';

const A = '11111111-1111-4111-8111-111111111111' as BusinessId;
const B = '22222222-2222-4222-8222-222222222222' as BusinessId;

/** A stand-in pool that answers nothing, each business it opens recorded; `fails` decides who throws. */
function standIn(fails: (businessId: string) => boolean = () => false) {
  const opened: string[] = [];
  const database = {
    withBusiness: async (businessId: string): Promise<unknown> => {
      opened.push(businessId);
      if (fails(businessId)) throw new Error('A rolled back');
      return await Promise.resolve([]);
    },
  } as unknown as Database;
  return { database, opened };
}

const keyed =
  (keys: Readonly<Record<string, BusinessId>>) =>
  async (key: string): Promise<string | undefined> =>
    await Promise.resolve(keys[key]);

afterEach(() => {
  vi.restoreAllMocks();
});

it('a key that resolves to nothing is named as a failure, and the next business has its turn', async () => {
  const { database, opened } = standIn();
  const outcome = await passDeployment(
    database,
    keyed({ bravo: B }),
    ['gone', 'bravo'],
    registerEffectLookup,
  );
  expect(outcome).toMatchObject({
    ok: false,
    failures: [{ key: 'gone', problem: expect.stringContaining('"gone" does not resolve') }],
    businesses: [{ key: 'bravo', businessId: B }],
  });
  expect(opened).toContain(B);
});

it('a key lookup that throws is a failure, never a business with nothing to do', async () => {
  const { database, opened } = standIn();
  const outcome = await passDeployment(
    database,
    async (key) => {
      if (key === 'alpha') throw new Error('the lookup did not answer');
      return await Promise.resolve(B);
    },
    ['alpha', 'bravo'],
    registerEffectLookup,
  );
  expect(outcome).toMatchObject({
    ok: false,
    failures: [{ key: 'alpha' }],
    businesses: [{ key: 'bravo' }],
  });
  expect(opened).toContain(B);
});

it('a provider phase that throws ends that business alone, and one silent set serves every business', async () => {
  const { database } = standIn();
  const asked: { businessId: string; silent: string[] }[] = [];
  const outcome = await passDeployment(
    database,
    keyed({ alpha: A, bravo: B }),
    ['alpha', 'bravo'],
    registerEffectLookup,
    async (_database, businessId, unanswered) => {
      asked.push({ businessId, silent: [...unanswered] });
      unanswered.add('replay');
      if (businessId === A) throw new Error('the provider phase failed');
      await Promise.resolve();
    },
  );
  expect(outcome).toMatchObject({
    ok: false,
    failures: [{ key: 'alpha' }],
    businesses: [{ key: 'bravo' }],
  });
  // What the failing business learned about a silent provider still spares the next one.
  expect(asked).toStrictEqual([
    { businessId: A, silent: [] },
    { businessId: B, silent: ['replay'] },
  ]);
});

it('two keys naming one business give it one turn', async () => {
  const { database, opened } = standIn();
  const outcome = await passDeployment(
    database,
    keyed({ alpha: A, again: A }),
    ['alpha', 'again'],
    registerEffectLookup,
  );
  expect(outcome).toMatchObject({ ok: true, businesses: [{ key: 'alpha' }] });
  const alone = standIn();
  await passDeployment(alone.database, keyed({ alpha: A }), ['alpha'], registerEffectLookup);
  expect(opened).toStrictEqual(alone.opened);
});

it('start-up recovery still stops at the first business that fails', async () => {
  const { database, opened } = standIn((id) => id === A);
  const resolve = keyed({ alpha: A, bravo: B });
  expect(await recoverDeployment(database, resolve, ['alpha', 'bravo'])).toMatchObject({
    ok: false,
  });
  expect(opened).toStrictEqual([A]);
  // An unknown key stops the start before any business is opened.
  expect((await recoverDeployment(database, resolve, ['bravo', 'gone'])).ok).toBe(false);
  expect(opened).toStrictEqual([A]);
});

it('the interval logs the failure and what the other business recovered', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const lines = vi.spyOn(console, 'log').mockImplementation(() => {});
  const sweeper = startSweeper(
    async () =>
      await Promise.resolve({
        ok: false as const,
        problem: 'sweep for business "alpha" rolled back',
        failures: [{ key: 'alpha', problem: 'sweep for business "alpha" rolled back' }],
        businesses: [
          {
            key: 'bravo',
            businessId: B,
            classified: [{ released: true, state: 'abandoned' } as never],
          },
        ],
      }),
    5,
  );
  await expect
    .poll(() => lines.mock.calls.flat(), { timeout: 2_000 })
    .toContain('sweep: bravo committed, 1 released, 0 held as unknown liabilities');
  await sweeper.stop();
  expect(errors.mock.calls.flat()).toContain('api: sweep for business "alpha" rolled back');
});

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
      expect(await bravo.money(lost), `tick ${String(at)}`).toMatchObject({
        state: 'abandoned',
        attempt_state: 'abandoned',
        envelope_held: '0',
        lease_state: 'expired',
      });
      // eslint-disable-next-line no-await-in-loop
      expect(await alpha.snapshot(), 'the failing business is half released').toStrictEqual(before);
    }

    // Its next good tick recovers it once, whole.
    expect(await tick(s.db.app)).toMatchObject({ ok: true });
    expect(await alpha.money(stuck)).toMatchObject({
      state: 'abandoned',
      envelope_held: '0',
      lease_state: 'expired',
    });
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
    expect(await bravo.money(lost)).toMatchObject({ state: 'abandoned', envelope_held: '0' });

    expect(await tick(s.db.app)).toMatchObject({ ok: true });
    expect(await alpha.money(gone)).toMatchObject({ state: 'actual', attempt_state: 'settled' });
    expect(await alpha.effects(gone)).toBe(1);
  },
);
