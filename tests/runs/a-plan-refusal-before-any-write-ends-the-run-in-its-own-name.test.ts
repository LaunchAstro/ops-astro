// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A ChatGPT plan refusal custody judged at present(), before any write (sign-in needed, refresh failed, store failed), is released unsent and ends the attempt cancelled in its own code, never held as an unknown liability.
//
// The owner's ChatGPT plan refused by custody at `present()`, before anything
// is written: sign-in needed, refresh failed or store failed. The hosted call
// is released as unsent and the attempt ends `cancelled` in that code, never
// held as an unknown liability waiting for a person, even though the plan
// operations declare no nothing-happened codes of their own. Custody is the
// seam; the HTTP door, the broker, settlement and the database are real.

import { randomUUID } from 'node:crypto';
import { expect, it as vitestIt } from 'vitest';
import type { ModelBroker } from '../../packages/core-commands/src/commands/model-call.ts';
import {
  catalogue,
  REPLAY_COMPOSE,
  replayAdapter,
  replayCostMinor,
  type ModelOperationDeclaration,
} from '../../packages/core-connectors/src/index.ts';
import type { Custody } from '../../packages/core-custody/src/index.ts';
import { liveWork, type Work } from '../runtime/schedules-harness.ts';
import {
  authorityOf,
  brokerOver,
  callsOf,
  door,
  modelCall,
  modelCallBody,
  named,
  noDatabase,
  outcomesOf,
  s,
  shapeOf,
  useStopWorld,
} from './run-stop-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;

useStopWorld('planunsent');

/** Declared as the plan's operations are: no nothing-happened code of its own. */
const ON_PLAN: ModelOperationDeclaration = {
  ...REPLAY_COMPOSE,
  key: 'model.replay_on_plan_unsent',
  nothingHappened: [],
};

const refusing = (code: string): Custody => ({
  ...brokerOver().custody,
  dispatch: async () => await Promise.resolve({ kind: 'refused', started: false, code }),
});

const planBroker = (custody: Custody): ModelBroker => ({
  ...brokerOver(custody),
  operations: catalogue([REPLAY_COMPOSE, ON_PLAN]),
  providers: new Map([['replay', { build: replayAdapter, price: replayCostMinor }]]),
});

for (const code of [
  'SUBSCRIPTION_SIGN_IN_NEEDED',
  'SUBSCRIPTION_REFRESH_FAILED',
  'SUBSCRIPTION_STORE_FAILED',
] as const) {
  it(`${code} at present() is released unsent and ends the attempt cancelled in its own code`, async () => {
    const work: Work = await liveWork(s, `plan unsent ${code} ${randomUUID()}`, 2_000);
    const app = door(s.db.app, planBroker(refusing(code)));
    const answer = await modelCall(work, app, modelCallBody(work, ON_PLAN.key));

    expect(answer.body['detail'], JSON.stringify(answer.body)).toMatchObject({
      state: 'released',
      outcome: 'CALL_RELEASED',
    });
    expect(await callsOf(work), 'released whole, never liability_unknown').toMatchObject([
      { state: 'released' },
    ]);
    expect(shapeOf(await outcomesOf(work))).toEqual([named('cancelled', code)]);
    expect(await authorityOf(work)).toMatchObject({ lease: 'released', cause: 'work_retired' });
  });
}
