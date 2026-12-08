// SPDX-License-Identifier: AGPL-3.0-only
//
// Sol's rounds 1 to 3 on #2752 (#2717): S2752-2 (twice: a long wait, then a
// short one), S2752-3 and S2752-7, each Sol's own failing scenario as a named
// test. S2752-1 and S2752-4 are in sign-in-code-step.test.ts.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { connectAsAdmin, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import type { SignInLookup } from '../../packages/core-records/src/identity/sign-in.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import { addClient } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import {
  api,
  build,
  ended,
  endingsBackdated,
  memberIn,
  OWN_PAGES,
  post,
  signals,
  tokenFor,
  useSignInWorld,
  world,
} from './sign-in-world.ts';

useSignInWorld('signin2752s');

/** A promise's resolver until the promise is made. */
const waitsForNothing = (): void => {};

const twoSignals = (): number =>
  signals.filter((each) => String(each.kind) === 'login-in-two-businesses').length;

/** A client login of alpha whose one party-scoped share lapses `seconds` from now. */
async function clientWithShareLapsing(seconds: number): Promise<string> {
  const subject = `lapsing-${randomUUID()}`;
  const clientId = randomUUID();
  await addClient(world.db.app, world.alpha, clientId, world.ada as never);
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    const personId = await insertPerson(tx, 'client-contact');
    await insertActor(tx, personId);
    await insertMapping(tx, await insertLogin(tx, subject), personId, world.ada.actorId as string);
    await tx.query(
      `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
                                  collection, action, granted_by_actor_id, expires_at)
       values ($1, $2, 'person', $3, 'party', $4, 'client', 'read', $5,
               clock_timestamp() + make_interval(secs => $6))`,
      [tx.businessId, randomUUID(), personId, clientId, world.ada.actorId, seconds],
    );
  });
  return subject;
}

/** Opens nothing: no business transaction waits to start. */
const STARTS_AT_ONCE = { entered: waitsForNothing, open: Promise.resolve() };

/**
 * The world's database, with `reached` called when the sign-in asks for the
 * business's chain. A business transaction calls `start.entered`, then begins
 * only once `start.open` settles.
 */
function watchingTheChain(
  reached: () => void,
  start: { readonly entered: () => void; readonly open: Promise<void> } = STARTS_AT_ONCE,
): Database {
  return new Proxy(world.db.app, {
    get(target, property) {
      if (property !== 'withBusiness') {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      }
      return async (...[id, run, options]: Parameters<Database['withBusiness']>) => {
        start.entered();
        await start.open;
        return await target.withBusiness(
          id,
          async (tx) =>
            await run({
              ...tx,
              query: async (text: string, values?: readonly unknown[]) => {
                if (text.includes('pg_advisory_xact_lock_shared')) reached();
                return await tx.query(text, values as unknown[]);
              },
            } as typeof tx),
          options,
        );
      };
    },
  });
}

/** A business call that holds the business's chain until `release`, as every command does at commit. */
async function holdingTheChain(blocker: ReturnType<typeof connectAsAdmin>): Promise<{
  readonly release: () => void;
  readonly held: Promise<void>;
}> {
  let release: () => void = waitsForNothing;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = waitsForNothing;
  const holding = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const held = blocker.transaction(async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      world.alpha.toLowerCase(),
    ]);
    locked();
    await released;
  });
  await holding;
  return { release, held };
}

/** The subject's factor, enrolled and verified through the API, as the person does it. */
async function verifyFactorOf(subject: string): Promise<void> {
  const token = await tokenFor(subject);
  for (const step of ['enrol', 'verify'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- enrol, then verify
    const response = await api.fetch(
      new Request(`http://api.test${personPath('alpha', `/account/factor/${step}`)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(step === 'enrol' ? {} : { code: '123456' }),
      }),
    );
    expect(response.status, `factor ${step}`).toBe(200);
  }
  // The factor change ends the sessions it was made in; later tokens are new ones.
  await endingsBackdated(subject);
}

/** How long until the subject's one share lapses, by the database's clock, in ms. */
async function untilLapse(subject: string): Promise<number> {
  const [row] = await world.db.admin.execute<{ readonly ms: number }>(
    `select extract(epoch from g.expires_at - clock_timestamp()) * 1000 as ms
       from public.grants g
       join public.person_logins m on m.person_id = g.subject_id
       join public.logins l on l.id = m.login_id
      where l.subject = $1`,
    [subject],
  );
  return Number(row?.ms);
}

describe.skipIf(serverUrl === undefined)('Sol round 1 on #2752', () => {
  it('Sol proof, criterion 2: a sole share that lapses while the admission waits for the business is judged when the wait ends, and no key leaves', async () => {
    const subject = await clientWithShareLapsing(1);
    const url = new URL(process.env['DATABASE_ADMIN_URL'] ?? '');
    url.pathname = `/${world.db.name}`;
    const blocker = connectAsAdmin(url.toString(), { source: 'sol-2752-2' });
    try {
      let release: () => void = waitsForNothing;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = waitsForNothing;
      const holding = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // A write in alpha holds the business's chain, as every command does at commit.
      const held = blocker.transaction(async (execute) => {
        await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          world.alpha.toLowerCase(),
        ]);
        locked();
        await released;
      });
      await holding;
      let reached: () => void = waitsForNothing;
      const atTheChain = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const token = await tokenFor(subject);
      const pending = post(
        'business',
        token,
        {},
        OWN_PAGES,
        '',
        build(world.db.admin, watchingTheChain(reached)),
      );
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

  it('Sol proof, round 2, criterion 2: a sole share that lapses during a short wait for the business is judged lapsed, and no key leaves', async () => {
    const subject = await clientWithShareLapsing(3);
    const url = new URL(process.env['DATABASE_ADMIN_URL'] ?? '');
    url.pathname = `/${world.db.name}`;
    const blocker = connectAsAdmin(url.toString(), { source: 'sol-2752-2-short' });
    try {
      let release: () => void = waitsForNothing;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = waitsForNothing;
      const holding = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const held = blocker.transaction(async (execute) => {
        await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          world.alpha.toLowerCase(),
        ]);
        locked();
        await released;
      });
      await holding;
      let entered: () => void = waitsForNothing;
      const atTheDoor = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let open: () => void = waitsForNothing;
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      let reached: () => void = waitsForNothing;
      const atTheChain = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const token = await tokenFor(subject);
      const pending = post(
        'business',
        token,
        {},
        OWN_PAGES,
        '',
        build(world.db.admin, watchingTheChain(reached, { entered, open: opened })),
      );
      // The business transaction starts 100 ms before the share lapses, and
      // waits on the chain until 25 ms after: far under any retry threshold.
      await atTheDoor;
      await delay(Math.max(0, (await untilLapse(subject)) - 100));
      open();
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

  it('Sol proof, round 3, criterion 4: a sole share that lapses while a client with a verified factor waits for the business asks for no code and ends the half-made sign-in', async () => {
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
    const url = new URL(process.env['DATABASE_ADMIN_URL'] ?? '');
    url.pathname = `/${world.db.name}`;
    const blocker = connectAsAdmin(url.toString(), { source: 'sol-2752-7' });
    try {
      const { release, held } = await holdingTheChain(blocker);
      let reached: () => void = waitsForNothing;
      const atTheChain = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const session = randomUUID();
      const token = await tokenFor(subject, session);
      const pending = post(
        'business',
        token,
        {},
        OWN_PAGES,
        '',
        build(world.db.admin, watchingTheChain(reached)),
      );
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

  it('Sol proof, criterion 3: an outage while abandon learns of a login in two businesses loses neither the ending nor the one report', async () => {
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
