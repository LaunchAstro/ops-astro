// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: sign-in when something changes mid-call (#2717): a sole share that lapses while the sign-in waits for the business keys gives no key and asks for no code, and an outage while abandon learns of a login in two businesses loses neither the ending nor its one report
//
// Sign-in when something changes mid-call (#2717): a client login's one share
// lapsing while its admission waits for the business (a long wait, a short one,
// and a client with a verified factor), and an outage while abandon learns of a
// login in two businesses. The other mid-call races are in sign-in-race-*.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SignInLookup } from '../../packages/core-records/src/identity/sign-in.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  chainBlocker,
  clientWithShareLapsing,
  holdingTheChain,
  opening,
  postWatched,
  untilLapse,
  verifyFactorOf,
} from './sign-in-mid-call.ts';
import {
  build,
  ended,
  memberIn,
  OWN_PAGES,
  post,
  signals,
  tokenFor,
  useSignInWorld,
  world,
} from './sign-in-world.ts';

useSignInWorld('signin2752s');

const twoSignals = (): number =>
  signals.filter((each) => String(each.kind) === 'login-in-two-businesses').length;

describe.skipIf(serverUrl === undefined)('sign-in: a share lapsing or an outage mid-call', () => {
  it('a sole share that lapses while the admission waits for the business is judged when the wait ends, and no key leaves', async () => {
    const subject = await clientWithShareLapsing(1);
    const blocker = chainBlocker('share-lapses-long-wait');
    try {
      // A write in alpha holds the business's chain, as every command does at commit.
      const { release, held } = await holdingTheChain(blocker);
      const { pending, atTheChain } = postWatched(await tokenFor(subject));
      await atTheChain;
      await delay(2000);
      release();
      await held;
      const answer = await pending;
      expect(answer.body['key'], 'the share lapsed before the admission read it').toBeUndefined();
      expect(answer.status).toBe(401);
    } finally {
      await blocker.close();
    }
  });
});

describe.skipIf(serverUrl === undefined)('sign-in: a share lapsing or an outage mid-call', () => {
  it('a sole share that lapses during a short wait for the business is judged lapsed, and no key leaves', async () => {
    const subject = await clientWithShareLapsing(3);
    const blocker = chainBlocker('share-lapses-short-wait');
    try {
      const { release, held } = await holdingTheChain(blocker);
      const door = opening();
      const gate = opening();
      const { pending, atTheChain } = postWatched(await tokenFor(subject), {
        entered: door.resolve,
        open: gate.promise,
      });
      // The business transaction starts 100 ms before the share lapses, and
      // waits on the chain until 25 ms after: far under any retry threshold.
      await door.promise;
      await delay(Math.max(0, (await untilLapse(subject)) - 100));
      gate.resolve();
      await atTheChain;
      await delay(Math.max(0, (await untilLapse(subject)) + 25));
      release();
      await held;
      const answer = await pending;
      expect(answer.body['key'], 'the share lapsed during the wait').toBeUndefined();
      expect(answer.status).toBe(401);
    } finally {
      await blocker.close();
    }
  });
});

describe.skipIf(serverUrl === undefined)('sign-in: a share lapsing or an outage mid-call', () => {
  it('a sole share that lapses while a client with a verified factor waits for the business asks for no code and ends the half-made sign-in', async () => {
    const subject = await clientWithShareLapsing(60);
    await verifyFactorOf(subject);
    await world.db.admin.execute(
      `update public.grants set expires_at = clock_timestamp() + interval '1 second'
        where subject_id in (select m.person_id from public.person_logins m
                               join public.logins l
                                 on l.business_id = m.business_id and l.id = m.login_id
                              where l.subject = $1)`,
      [subject],
    );
    const blocker = chainBlocker('share-lapses-factor');
    try {
      const { release, held } = await holdingTheChain(blocker);
      const session = randomUUID();
      const { pending, atTheChain } = postWatched(await tokenFor(subject, session));
      await atTheChain;
      await delay(2000);
      release();
      await held;
      const answer = await pending;
      expect(
        [answer.status, answer.body['code'], answer.body['answer']],
        'the share lapsed while the admission waited: no code asked for',
      ).toEqual([401, 'AUTH_UNKNOWN_LOGIN', undefined]);
      expect(await ended(session), 'the half-made sign-in is ended').toBe(true);
    } finally {
      await blocker.close();
    }
  });
});

describe.skipIf(serverUrl === undefined)('sign-in: a share lapsing or an outage mid-call', () => {
  it('an outage while abandon learns of a login in two businesses loses neither the ending nor the one report', async () => {
    const subject = `dup-abandon-${randomUUID()}`;
    await memberIn('alpha', subject);
    await memberIn('bravo', subject);
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    let failing = true;
    const lookup: SignInLookup = {
      transaction: async (run) =>
        await world.db.admin.transaction(
          async (execute) =>
            await run(async (text, values) => {
              if (failing && text.includes('sign_in_businesses')) {
                throw new Error('the sign-in login dropped');
              }
              return await execute(text, values);
            }),
        ),
    } as SignInLookup;
    const abandoned = await post('abandon', token, {}, OWN_PAGES, '', build(lookup));
    expect([200, 503]).toContain(abandoned.status);
    failing = false;
    const again = await post('business', token);
    expect(again.status).toBe(401);
    if (abandoned.status === 503) {
      expect((await post('abandon', token)).body).toEqual({ ok: true });
    }
    expect(await ended(session)).toBe(true);
    expect(twoSignals(), 'the login in two businesses is reported once').toBe(1);
  });
});

describe.skipIf(serverUrl === undefined)('the connection that holds the chain', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // The isolation run gives DATABASE_URL alone; a run of this file by itself gives both (#3761).
  it("reaches the world's database with DATABASE_URL alone", async () => {
    vi.stubEnv('DATABASE_URL', serverUrl);
    vi.stubEnv('DATABASE_ADMIN_URL', '');
    delete process.env['DATABASE_ADMIN_URL'];
    const blocker = chainBlocker('database-url-alone');
    try {
      expect(await blocker.execute('select current_database() as name')).toEqual([
        { name: world.db.name },
      ]);
    } finally {
      await blocker.close();
    }
  });
});
