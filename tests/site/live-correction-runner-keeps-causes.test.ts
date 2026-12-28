// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C80's runner keeps what went wrong: a failed receipt holds the guarded calls' refusals beside its own code, a failed task call stays the run's failure when the ask's settle fails too, and the register takes an effect only at the lease's own fence.
//
// C80's runner keeps what went wrong: a failed receipt holds every refusal
// the guarded calls recorded beside its own code, a task call that failed is
// the run's failure even when settling the ask fails too, and the register
// takes an effect only from a lease at its own fence. Every provider here is
// a double.

import { describe, expect, it } from 'vitest';
import { BEFORE } from './c80-world.ts';
import { doubles } from './c80-runner-doubles.ts';
import { runLivePublish } from '../../packages/core-commands/src/index.ts';
import { registerCorrectionEffect } from '../../packages/core-commands/src/commands/live-correction-effect.ts';
import {
  approved,
  at,
  entries,
  lease,
  publish,
  receipt,
  serverUrl,
  useRegisterWorld,
  w,
} from './c80-register-world.ts';

useRegisterWorld();

describe.skipIf(serverUrl === undefined)('C80 publish, a failed receipt', () => {
  it('keeps the refusals the guarded calls recorded beside the code it failed on', async () => {
    const id = await approved();
    const ports = doubles({
      readSource: () => {
        ports.seen.sourceReads += 1;
        const read = { kind: 'ok', value: { content: BEFORE, revision: 'rev-1' } } as const;
        const lost = { kind: 'unknown', code: 'PROVIDER_TIMEOUT' } as const;
        return Promise.resolve(ports.seen.sourceReads === 1 ? read : lost);
      },
      refusals: () => (ports.seen.sourceReads > 1 ? ['PROVIDER_TIMEOUT'] : []),
    });
    expect(await publish(id, ports)).toMatchObject({ kind: 'recorded', state: 'failed' });
    expect((await receipt(id, 'publish'))['refusals_raised']).toEqual({
      observed: 'PROVIDER_TIMEOUT CONTENT_DRIFT_UNCHECKED',
    });
  });
});

describe.skipIf(serverUrl === undefined)('C80 publish, an unknown asked of a person', () => {
  it('fails the run with the task call’s error when settling the ask fails too', async () => {
    const id = await approved();
    const crashed = doubles({
      publish: () => Promise.reject(new Error('worker lost after the take')),
    });
    await expect(publish(id, crashed)).rejects.toThrow('worker lost');
    const app = w.world.db.app;
    let lost = false;
    const db: typeof app = {
      ...app,
      withBusiness: (business, run) =>
        lost ? Promise.reject(new Error('database lost')) : app.withBusiness(business, run),
    };
    const later = doubles({
      raiseTask: () => {
        lost = true;
        return Promise.reject(new Error('task service down'));
      },
    });
    await expect(runLivePublish(db, at(id), later)).rejects.toThrow('task service down');
  });
});

describe.skipIf(serverUrl === undefined)('C80 effect register, the fence', () => {
  it('writes no entry for the lease holder at a fence other than its lease’s', async () => {
    const id = await approved();
    const answer = { revision: 'rev-2', deploymentId: 'dep-2', dispatchToken: 'sha256:any' };
    const stale = { ...at(id), fence: lease.fence + 1 };
    const correction = { id, taskId: lease.taskId };
    expect(
      await registerCorrectionEffect(w.world.db.app, stale, correction, 'publish', answer),
    ).toBe(false);
    expect(await entries(id)).toEqual([]);
  });
});
