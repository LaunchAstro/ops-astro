// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: sign-in with no business field (#2717): a verified subject is found in its one business and admitted by the door's own rule, a client login by its live shares; another business, a revoked share, a two-business login and every bad bearer get the one wrong-password answer, and nothing before sign-in names a business
//
// #1999 PR 1 (#2717): sign-in finds the login's one business on the server.
// The proofs numbered as #1999 lists them, the first half: 1 to 5 and 8; the
// rest are in sign-in-session-rules-and-abandon.test.ts. Each drives the real route with a signed token and
// reads what left the server and what the database holds afterwards. Red on
// main: the routes do not exist (404).

import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createSupabaseVerifier } from '../../apps/api/auth/supabase.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { findSignInBusiness } from '../../packages/core-records/src/identity/sign-in.ts';
import type { VerifiedSubject } from '../../packages/core-records/src/identity/verified-subject.ts';
import { ACCEPTANCE_ISSUER, serverUrl } from '../acceptance/world.ts';
import { signBearer, signForged, testSignIn } from '../support/sign-in.ts';
import {
  ended,
  memberIn,
  now,
  OWN_PAGES,
  post,
  seen,
  served,
  signals,
  tokenFor,
  useSignInWorld,
  world,
} from './sign-in-world.ts';

useSignInWorld('signin1999');

const LOGOUT = 'POST /logout?scope=local';

/** The one refusal every unverified or unadmitted sign-in gets: a missing bearer's bytes. */
const refusal = async (): Promise<string> => (await post('business')).text;

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
  it('5. sign-in lands straight in the one business: a password token answers that key and nothing else, and the trade and person read admit', async () => {
    const token = await tokenFor(world.mia.subject);
    const answer = await post('business', token);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ answer: 'business', key: 'alpha' });
    expect(answer.setCookie).toBeNull();
    expect(await served(token)).toBe(200);
  });

  it('1. a bearer for subject A opens A’s one business whatever the body, query, headers or token metadata name', async () => {
    const token = await tokenFor(world.mia.subject, randomUUID(), {
      extra: { app_metadata: { business: 'bravo' }, user_metadata: { businessKey: 'bravo' } },
    });
    const answer = await post(
      'business',
      token,
      { businessKey: 'bravo', subject: world.bea.subject, sessionId: randomUUID() },
      { ...OWN_PAGES, 'x-business-key': 'bravo', 'x-forwarded-for': '10.0.0.1' },
      '?business=bravo&subject=x',
    );
    expect(answer.body).toEqual({ answer: 'business', key: 'alpha' });
  });

  it('1. a spread copy of a verified subject handed to the sign-in module is refused uniformly', async () => {
    const verify = createSupabaseVerifier(testSignIn(ACCEPTANCE_ISSUER));
    const probe = new Hono();
    const results: unknown[] = [];
    probe.post('/', async (context) => {
      const presented = await verify(context.req);
      if (typeof presented !== 'object' || presented === null) return context.text('none');
      results.push(await findSignInBusiness(world.db.admin, world.db.app, presented, 'required'));
      const copy: VerifiedSubject = { ...presented };
      results.push(await findSignInBusiness(world.db.admin, world.db.app, copy, 'required'));
      return context.text('ok');
    });
    const token = await tokenFor(world.mia.subject);
    await probe.fetch(
      new Request('http://x/', { method: 'POST', headers: { authorization: `Bearer ${token}` } }),
    );
    expect(results[0]).toMatchObject({ found: 'business', key: 'alpha' });
    expect(results[1]).toEqual({ found: 'none', end: false, twoBusinesses: false });
  });
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
  it('2. the same subject text under another provider matches no login', async () => {
    const rows = await world.db.admin.transaction(async (execute) => {
      await execute('set local role ops_astro_sign_in');
      return await execute<{ readonly id: string }>(
        'select id from unnest(ops.sign_in_businesses($1, $2)) as id',
        ['google', world.mia.subject],
      );
    });
    expect(rows).toEqual([]);
    const own = await world.db.admin.transaction(async (execute) => {
      await execute('set local role ops_astro_sign_in');
      return await execute<{ readonly id: string }>(
        'select id from unnest(ops.sign_in_businesses($1, $2)) as id',
        ['supabase', world.mia.subject],
      );
    });
    expect(own.map((row) => row.id)).toEqual([world.alpha]);
  });

  it('3. an agent login, an inactive mapping, an inactive actor, an ended access and an ended membership with no live share are refused with the wrong-password class and open nothing', async () => {
    const expected = await refusal();
    const cases = await refusedLogins();

    for (const [label, subject] of cases) {
      const sessionId = randomUUID();
      // oxlint-disable-next-line no-await-in-loop
      const answer = await post('business', await tokenFor(subject, sessionId));
      expect(answer.status, label).toBe(401);
      expect(answer.text, label).toBe(expected);
      // oxlint-disable-next-line no-await-in-loop
      expect(await ended(sessionId), `${label}: the half-made sign-in is ended`).toBe(true);
    }
  });
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
  it('4. a login with rows in two businesses is refused, opens neither, has its session ended, records one login-in-two-businesses signal, and a replayed bearer is refused', async () => {
    const subject = `twice-${randomUUID()}`;
    await memberIn('alpha', subject);
    await memberIn('bravo', subject);
    const sessionId = randomUUID();
    const token = await tokenFor(subject, sessionId);
    const answer = await post('business', token);
    expect(answer.status).toBe(401);
    expect(answer.text).toBe(await refusal());
    expect(await ended(sessionId)).toBe(true);
    expect(seen.filter((each) => each.route === LOGOUT)).toHaveLength(1);
    expect(signals.filter((each) => String(each.kind) === 'login-in-two-businesses')).toEqual([
      { kind: 'login-in-two-businesses' },
    ]);
    const replay = await post('business', token);
    expect(replay.text).toBe(await refusal());
    expect(seen.filter((each) => each.route === LOGOUT)).toHaveLength(1);
  });
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
  it('8. a missing, forged, wrong-issuer, wrong-audience, unsigned, subjectless, sessionless or agent bearer gets one identical AUTH_UNKNOWN_LOGIN from business and factor, and abandon ends nothing', async () => {
    const subject = world.mia.subject;
    const base = {
      sub: subject,
      aud: 'authenticated',
      iss: ACCEPTANCE_ISSUER,
      exp: now() + 600,
      session_id: randomUUID(),
    };
    const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify(base)).toString('base64url')}.`;
    const bad: [string, string | undefined][] = [
      ['missing', undefined],
      ['forged', await signForged(base)],
      ['wrong issuer', await signBearer({ ...base, iss: 'http://127.0.0.1:1/elsewhere' })],
      ['wrong audience', await signBearer({ ...base, aud: 'anon' })],
      ['unsigned', unsigned],
      ['subjectless', await signBearer({ ...base, sub: undefined })],
      ['sessionless', await tokenFor(subject, null)],
      ['agent delegation', `oa_agent_${randomUUID()}`],
    ];
    const expected = await refusal();
    expect(JSON.parse(expected)).toMatchObject({
      refused: true,
      code: 'AUTH_UNKNOWN_LOGIN',
      names: [],
    });
    for (const [label, token] of bad) {
      // oxlint-disable-next-line no-await-in-loop
      const business = await post('business', token);
      // oxlint-disable-next-line no-await-in-loop
      const factor = await post('factor', token, { code: '123456' });
      // oxlint-disable-next-line no-await-in-loop
      const abandon = await post('abandon', token);
      expect([business.status, business.text], `${label} business`).toEqual([401, expected]);
      expect([factor.status, factor.text], `${label} factor`).toEqual([401, expected]);
      expect([abandon.status, abandon.body], `${label} abandon`).toEqual([200, { ok: true }]);
    }
    expect(seen).toEqual([]);
    const genuine = await post('business', await tokenFor(subject));
    expect(genuine.body).toEqual({ answer: 'business', key: 'alpha' });
  });
});

/**
 * Proof 3's logins: an agent's, an inactive mapping, an inactive actor, an
 * access ended through the real `access.end`, and a membership ended with no
 * live share, each with its label.
 */
async function refusedLogins(): Promise<[string, string][]> {
  // An agent's login.
  const agentRow = await world.db.admin.execute<{ readonly subject: string }>(
    `select l.subject from public.logins l join public.actor_logins m
        on m.business_id = l.business_id and m.login_id = l.id
      where l.business_id = $1 limit 1`,
    [world.alpha],
  );
  const cases: [string, string][] = [['agent login', agentRow[0]?.subject ?? '']];
  // An inactive mapping.
  const unmapped = `unmapped-${randomUUID()}`;
  const one = await memberIn('alpha', unmapped);
  await world.db.admin.execute(
    'update public.person_logins set active = false, deactivated_at = now() where business_id = $1 and login_id = $2',
    [world.alpha, one.loginId],
  );
  cases.push(['inactive mapping', unmapped]);
  // An inactive actor.
  const idle = `idle-${randomUUID()}`;
  const two = await memberIn('alpha', idle);
  await world.db.admin.execute(
    `update public.actors set active = false, deactivated_at = now()
      where business_id = $1 and id = $2`,
    [world.alpha, two.actorId],
  );
  cases.push(['inactive actor', idle]);
  // Access ended through the real `access.end`.
  const leaver = `leaver-${randomUUID()}`;
  const three = await memberIn('alpha', leaver);
  const endedAccess = await executeCommand(world.db.app, world.alpha, world.ada.presented, 'api', {
    command: 'access.end',
    operationId: randomUUID(),
    holderId: three.personId,
  });
  expect(isCommandRefusal(endedAccess), JSON.stringify(endedAccess)).toBe(false);
  cases.push(['ended access', leaver]);
  // A membership ended, no live share.
  const former = `former-${randomUUID()}`;
  const four = await memberIn('alpha', former);
  await world.db.admin.execute(
    `update public.memberships set active = false, ended_at = now()
      where business_id = $1 and person_id = $2`,
    [world.alpha, four.personId],
  );
  cases.push(['ended membership', former]);
  return cases;
}
