// SPDX-License-Identifier: AGPL-3.0-only
//
// The recurring reconciliation pass (`passDeployment` in
// `apps/api/recovery-entry.ts`) names each business it could not recover and
// gives the next its turn (#841, #1615): a key that resolves to nothing, a key
// lookup that throws and a provider phase that throws are failures, never
// "nothing to do". Start-up recovery still stops at the first failure. No
// database: a stand-in pool records who was opened. The money cases are in
// `recurring-recovery-gives-every-business-a-turn.test.ts`.

import { afterEach, expect, it, vi } from 'vitest';
import {
  passDeployment,
  recoverDeployment,
  registerEffectLookup,
  startSweeper,
} from '../../apps/api/recovery-entry.ts';
import type { BusinessId, Database } from '../../packages/core-records/src/index.ts';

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

it('stored files come last, and a fault there is said by its kind and fails no business', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { database, opened } = standIn();
  const swept: { businessId: string; opened: number }[] = [];
  const outcome = await passDeployment(
    database,
    keyed({ alpha: A, bravo: B }),
    ['alpha', 'bravo'],
    registerEffectLookup,
    undefined,
    async (_database, businessId) => {
      swept.push({ businessId, opened: opened.length });
      if (businessId === A) throw new Error('reference-7 of a client');
      return await Promise.resolve({
        audited: 0,
        objectsRemoved: 0,
        removalsFinished: 0,
        stuck: 0,
        waiting: 0,
      });
    },
  );
  expect(outcome).toMatchObject({ ok: true, businesses: [{ key: 'alpha' }, { key: 'bravo' }] });
  // Every other phase of both businesses was over before the first file.
  expect(swept).toStrictEqual([
    { businessId: A, opened: opened.length },
    { businessId: B, opened: opened.length },
  ]);
  const said = errors.mock.calls.flat().join(' ');
  expect(said).toContain('files: alpha rolled back');
  expect(said).not.toContain('reference-7');
});

it('a business that failed earlier in the pass has no turn for its files', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { database } = standIn((id) => id === A);
  const swept: string[] = [];
  const outcome = await passDeployment(
    database,
    keyed({ alpha: A, bravo: B }),
    ['alpha', 'bravo'],
    registerEffectLookup,
    undefined,
    async (_database, businessId) => {
      swept.push(businessId);
      return await Promise.reject(new Error('no store'));
    },
  );
  expect(outcome).toMatchObject({ ok: false, failures: [{ key: 'alpha' }] });
  expect(swept).toStrictEqual([B]);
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
