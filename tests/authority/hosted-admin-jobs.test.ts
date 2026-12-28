// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: The hosted key holder settles only the factor and ending jobs recorded for the caller's business; completed jobs never repeat provider effects.
/* eslint-disable max-lines-per-function -- each job keeps its tenant and replay assertions together */
import { describe, expect, it } from 'vitest';
import { runAuthAdmin } from '../../apps/auth-admin/run.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  apiWith,
  end,
  harness,
  scripted,
  teammate,
  useEndAccessWorld,
} from './c58-end-access-world.ts';
import { factorFake, owedReset } from './c59-factor-reset-world.ts';

useEndAccessWorld();

describe.skipIf(serverUrl === undefined)('recorded hosted admin jobs', () => {
  it('clears only the recorded factor in its own business, and never repeats a completed job', async () => {
    const owed = await owedReset('hosted-factor');
    const fake = factorFake();
    const deps = {
      database: harness.world.db.app,
      provider: fake.provider,
      setPassword: () => Promise.resolve('fault' as const),
    };
    expect(
      (await runAuthAdmin(deps, { job: 'factor', business: harness.world.bravo, id: owed.id })).ok,
    ).toBe(false);
    expect(fake.calls).toEqual([]);
    const job = { job: 'factor' as const, business: harness.world.alpha, id: owed.id };
    expect(await runAuthAdmin(deps, job)).toEqual({ ok: true, value: 'done' });
    expect(await runAuthAdmin(deps, job)).toEqual({ ok: true, value: 'done' });
    expect(fake.calls).toEqual([
      { subject: owed.person.presented.subject, factorId: owed.factorId },
    ]);
    expect(fake.others).toEqual([]);
  });

  it('bans only the login named by an authorised ending and does not repeat settled provider steps', async () => {
    const { person } = await teammate('hosted-ending');
    const answer = await end(apiWith(), person.personId);
    expect(answer.status).toBe(200);
    const ids = (answer.body['detail'] as { endingIds: string[] }).endingIds;
    expect(ids).toHaveLength(1);
    const fake = scripted();
    const deps = {
      database: harness.world.db.app,
      provider: fake.provider,
      setPassword: () => Promise.resolve('fault' as const),
    };
    const id = ids[0] ?? '';
    expect((await runAuthAdmin(deps, { job: 'ban', business: harness.world.bravo, id })).ok).toBe(
      false,
    );
    expect(fake.calls).toEqual([]);
    const job = { job: 'ban' as const, business: harness.world.alpha, id };
    expect(await runAuthAdmin(deps, job)).toEqual({ ok: true, value: 'done' });
    expect(await runAuthAdmin(deps, job)).toEqual({ ok: true, value: 'done' });
    expect(fake.calls).toEqual([
      { step: 'endSessions', subject: person.presented.subject },
      { step: 'deactivate', subject: person.presented.subject },
    ]);
  });
});
