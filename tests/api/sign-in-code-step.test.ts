// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the sign-in code step (#2717): a password-only token for a login with a verified factor is asked for its code with no business named, and a factor, session or membership change committed first is seen by the business transaction
//
// #1999 PR 1 (#2717), proofs 9 and 11: the second factor before any business
// opens, and a change committed on another connection before the business
// transaction is seen by it. Red on main: the routes do not exist (404).

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Database } from '../../packages/core-records/src/tenancy/database.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import {
  answerWith,
  build,
  endingsBackdated,
  seen,
  UPGRADING,
  ended,
  json,
  memberIn,
  OWN_PAGES,
  post,
  tokenFor,
  useSignInWorld,
  world,
  api,
} from './sign-in-world.ts';

useSignInWorld('signin1999c');

/** A member of alpha whose login has a verified authenticator factor, made through the real routes. */
async function withVerifiedFactor(): Promise<{
  readonly subject: string;
  readonly personId: string;
}> {
  const subject = `factor-${randomUUID()}`;
  const { personId } = await memberIn('alpha', subject);
  const token = await tokenFor(subject);
  const account = async (name: string, body: unknown): Promise<number> => {
    const response = await api.fetch(
      new Request(`http://api.test${personPath('alpha', `/account/factor/${name}`)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    return response.status;
  };
  expect(await account('enrol', {})).toBe(200);
  expect(await account('verify', { code: '123456' })).toBe(200);
  await endingsBackdated(subject);
  return { subject, personId };
}

/** `database`, with `before` run once, committed, ahead of its first business transaction. */
function racing(database: Database, before: () => Promise<void>): Database {
  let done = false;
  return new Proxy(database, {
    get(target, property) {
      if (property === 'withBusiness') {
        return async (...args: Parameters<Database['withBusiness']>) => {
          if (!done) {
            done = true;
            await before();
          }
          return await target.withBusiness(...args);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

describe.skipIf(serverUrl === undefined)('sign-in: the code step', () => {
  it('9. a password-only token for a login with a verified factor gets code with no business, the code answers an access token only, and then the business route answers the key', async () => {
    const { subject } = await withVerifiedFactor();
    const session = randomUUID();
    const password = await tokenFor(subject, session);
    const code = await post('business', password);
    expect([code.status, code.body]).toEqual([200, { answer: 'code' }]);
    expect(await ended(session)).toBe(false);

    answerWith({ 'POST /factors/factor-one/verify': UPGRADING });
    const factor = await post('factor', password, { code: '123456' });
    expect(factor.status).toBe(200);
    expect(Object.keys(factor.body)).toEqual(['accessToken']);
    expect(factor.setCookie).toBeNull();

    // The token the factor step handed back, as the page goes on with it.
    const upgraded = String(factor.body['accessToken']);
    expect((await post('business', upgraded)).body).toEqual({ answer: 'business', key: 'alpha' });
    expect(await ended(session)).toBe(false);
  });

  it('13. abandon after the code step ends the upgraded token’s session too: the provider keeps one session id', async () => {
    const { subject } = await withVerifiedFactor();
    const session = randomUUID();
    const password = await tokenFor(subject, session);
    answerWith({ 'POST /factors/factor-one/verify': UPGRADING });
    const factor = await post('factor', password, { code: '123456' });
    // S2752-4: the factor step verified and its token was admitted, or this proves nothing.
    expect([factor.status, Object.keys(factor.body)]).toEqual([200, ['accessToken']]);
    const upgraded = factor.body['accessToken'];
    if (typeof upgraded !== 'string') throw new Error('the factor step answered no token');
    expect(upgraded.split('.')).toHaveLength(3);
    expect((await post('business', upgraded)).body).toEqual({ answer: 'business', key: 'alpha' });
    expect((await post('abandon', password)).body).toEqual({ ok: true });
    expect(await ended(session)).toBe(true);
    const after = await post('business', upgraded);
    expect([after.status, after.body['key']]).toEqual([401, undefined]);
  });
});

describe.skipIf(serverUrl === undefined)('sign-in: the code step', () => {
  it('a standing refusal from the factor act, committed after the business was found, ends the half-made sign-in and signs it out once', async () => {
    const { subject, personId } = await withVerifiedFactor();
    const session = randomUUID();
    const password = await tokenFor(subject, session);
    const leaves = buildOver(
      racingAt(world.db.app, 2, async () => {
        await world.db.admin.execute(
          `update public.memberships set active = false, ended_at = now()
            where business_id = $1 and person_id = $2`,
          [world.alpha, personId],
        );
      }),
    );
    const before = seen.length;
    const refused = await post('factor', password, { code: '123456' }, OWN_PAGES, '', leaves);
    expect([refused.status, refused.body['code']]).toEqual([401, 'AUTH_UNKNOWN_LOGIN']);
    expect(await ended(session)).toBe(true);
    expect(
      seen.slice(before).filter((each) => each.route === 'POST /logout?scope=local'),
    ).toHaveLength(1);
    // Membership back: the same token stays refused, for its session has ended.
    await world.db.admin.execute(
      `update public.memberships set active = true, ended_at = null
        where business_id = $1 and person_id = $2`,
      [world.alpha, personId],
    );
    const again = await post('business', password);
    expect([again.status, again.body['key']]).toEqual([401, undefined]);
  });
});

describe.skipIf(serverUrl === undefined)('sign-in: the code step', () => {
  it('9. a malformed aal2 claim, a wrong code and an extra body field open nothing', async () => {
    const { subject } = await withVerifiedFactor();
    const session = randomUUID();
    // aal2 with no factor entry reads as the password alone.
    const malformed = await tokenFor(subject, session, { aal: 'aal2' });
    expect((await post('business', malformed)).body).toEqual({ answer: 'code' });

    answerWith({
      'POST /factors/factor-one/verify': json(422, { code: 'mfa_verification_failed' }),
    });
    const password = await tokenFor(subject, session);
    const wrong = await post('factor', password, { code: '000000' });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect(wrong.body['refused']).toBe(true);
    expect(wrong.text).not.toMatch(/alpha|bravo|accessToken/u);

    const extra = await post('factor', password, { code: '123456', businessKey: 'bravo' });
    expect(extra.body['code']).toBe('COMMAND_BODY_INVALID');
    expect(extra.text).not.toMatch(/alpha|bravo|accessToken/u);
    expect(await ended(session)).toBe(false);
  });
});

describe.skipIf(serverUrl === undefined)('sign-in: the code step', () => {
  it('11. a factor verified, a session ended or a membership ended on another connection before the business transaction is seen by it, with a stable control that opens once', async () => {
    // Control: nothing changes, it opens.
    const control = `control-${randomUUID()}`;
    await memberIn('alpha', control);
    const quiet = build(world.db.admin);
    expect(
      (await post('business', await tokenFor(control), {}, OWN_PAGES, '', quiet)).body,
    ).toEqual({
      answer: 'business',
      key: 'alpha',
    });

    // A membership ended on the owner connection first.
    const leaver = `leaver-${randomUUID()}`;
    const { personId } = await memberIn('alpha', leaver);
    const membershipEnds = racingApi(async () => {
      await world.db.admin.execute(
        `update public.memberships set active = false, ended_at = now()
          where business_id = $1 and person_id = $2`,
        [world.alpha, personId],
      );
    });
    const left = await post('business', await tokenFor(leaver), {}, OWN_PAGES, '', membershipEnds);
    expect([left.status, left.body['key']]).toEqual([401, undefined]);

    // The session signed out elsewhere first.
    const session = randomUUID();
    const sessionEnds = racingApi(async () => {
      await world.db.admin.execute(
        'insert into ops.ended_provider_sessions (session_id) values ($1)',
        [session],
      );
    });
    const out = await post(
      'business',
      await tokenFor(control, session),
      {},
      OWN_PAGES,
      '',
      sessionEnds,
    );
    expect([out.status, out.body['key']]).toEqual([401, undefined]);

    // A factor verified first: the sign-in is asked for its code.
    await askedForCodeWhenFactorVerifiedFirst();
  });
});

/** Proof 11's last race: a factor verified on another connection first, so the sign-in is asked for its code. */
async function askedForCodeWhenFactorVerifiedFirst(): Promise<void> {
  const later = `later-${randomUUID()}`;
  await memberIn('alpha', later);
  const enrolToken = await tokenFor(later);
  const account = async (name: string, body: unknown): Promise<number> =>
    (
      await api.fetch(
        new Request(`http://api.test${personPath('alpha', `/account/factor/${name}`)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${enrolToken}` },
          body: JSON.stringify(body),
        }),
      )
    ).status;
  expect(await account('enrol', {})).toBe(200);
  const factorVerified = racingApi(async () => {
    expect(await account('verify', { code: '123456' })).toBe(200);
    await endingsBackdated(later);
  });
  const asked = await post('business', await tokenFor(later), {}, OWN_PAGES, '', factorVerified);
  expect(asked.body).toEqual({ answer: 'code' });
}

/** `database`, with `before` run once, committed, ahead of its `n`th business transaction. */
function racingAt(database: Database, n: number, before: () => Promise<void>): Database {
  let calls = 0;
  return new Proxy(database, {
    get(target, property) {
      if (property === 'withBusiness') {
        return async (...args: Parameters<Database['withBusiness']>) => {
          calls += 1;
          if (calls === n) await before();
          return await target.withBusiness(...args);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

/** The API, its business transaction preceded once by `before` on another connection. */
function racingApi(before: () => Promise<void>): ReturnType<typeof build> {
  return buildOver(racing(world.db.app, before));
}

function buildOver(database: Database): ReturnType<typeof build> {
  return build(world.db.admin, database);
}
