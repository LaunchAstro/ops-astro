// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #1395: one recurring pass asks a silent provider once across businesses, though the business that asked then fails.
//
// One recurring pass asks a provider that does not answer once, however many
// businesses hold a call with it (#1395), and still does so when the business
// that asked it then fails (#841). It goes red if a business's turn starts a
// silent-provider set of its own, which costs the pass one timeout for each.

import { expect, it } from 'vitest';
import { passDeployment, registerEffectLookup } from '../../apps/api/recovery-entry.ts';
import { callerAudit } from '../../packages/core-commands/src/index.ts';
import { REPLAY_LOOKUP_PATH } from '../../packages/core-connectors/src/index.ts';
import { reconcileProviderCalls } from '../../packages/core-custody/src/index.ts';
import { openBilling } from '../runtime/t3d1-harness.ts';
import { seedSchedules } from '../runtime/schedules-harness.ts';
import {
  callsOf,
  dropped,
  faultBroker,
  noDatabase,
  s,
  useFaultWorld,
  world,
} from './aw-10-world.ts';

useFaultWorld('silentoncepass');

const lookups = (): number =>
  world.provider.seen.filter((request) => request.path === REPLAY_LOOKUP_PATH).length;

it.skipIf(noDatabase)(
  'a provider silent in one business is not asked again in the next, though the first then fails',
  async () => {
    const bravo = await seedSchedules(s.db, 'silentoncepass-bravo', 1_000_000);
    await openBilling(bravo);
    const held = [
      { on: s, run: await dropped('unavailable', s) },
      { on: bravo, run: await dropped('unavailable', bravo) },
    ];
    world.provider.lookupMode('slow');
    const broker = { ...faultBroker(), audit: callerAudit };

    for (const alphaFails of [false, true]) {
      const before = lookups();
      // eslint-disable-next-line no-await-in-loop -- one pass after another, as the interval runs them
      const outcome = await passDeployment(
        s.db.app,
        async (key) => await Promise.resolve(key === 'alpha' ? s.business : bravo.business),
        ['alpha', 'bravo'],
        registerEffectLookup,
        async (database, businessId, unanswered) => {
          await reconcileProviderCalls(database, businessId, broker, unanswered);
          if (alphaFails && businessId === s.business) throw new Error('alpha fails after asking');
        },
      );
      expect(outcome.ok).toBe(!alphaFails);
      expect(lookups() - before, 'the next business asked the silent provider again').toBe(1);
      for (const { on, run } of held) {
        // eslint-disable-next-line no-await-in-loop
        expect(await callsOf(on, run.work)).toMatchObject([
          {
            state: 'liability_unknown',
            reconcile_note: expect.stringMatching(/^could establish nothing: /u),
          },
        ]);
      }
    }
  },
  60_000,
);
