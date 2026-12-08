// SPDX-License-Identifier: AGPL-3.0-only
//
// #1999 PR 1 (#2717): sign-in finds the login's one business on the server.
// The proofs numbered as #1999 lists them (1 to 5, 8, 10, 12 to 15), and
// #2712's client login. Each drives the real route with a signed token and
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
import { addClient } from '../commands/fixture.ts';
import { signBearer, signForged, testSignIn } from '../support/sign-in.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import {
  doorAdmits,
  api,
  build,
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
const refusal = async (): Promise<string> => (await post('business', undefined)).text;

const keyOf = (answer: { readonly body: Record<string, unknown> }): unknown => answer.body['key'];

describe.skipIf(serverUrl === undefined)('#1999 PR 1: sign-in finds the one business', () => {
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
    const endedAccess = await executeCommand(
      world.db.app,
      world.alpha,
      world.ada.presented,
      'api',
      {
        command: 'access.end',
        operationId: randomUUID(),
        holderId: three.personId,
      },
    );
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

  it('10. an ended provider session, an ended subject session and an open reset are refused with no key, and the server ends nothing of its own on them', async () => {
    const expected = await refusal();
    // An ended provider session (signed out elsewhere).
    const out = randomUUID();
    await world.db.admin.execute(
      'insert into ops.ended_provider_sessions (session_id) values ($1)',
      [out],
    );
    expect((await post('business', await tokenFor(world.mia.subject, out))).text).toBe(expected);
    // An ended subject session: judged afresh once the ending is taken back.
    const subject = `subj-${randomUUID()}`;
    await memberIn('alpha', subject);
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    await world.db.admin.execute(
      `insert into ops.ended_subject_sessions (subject_digest, kept_session, ended_before)
       values (encode(sha256(convert_to($1, 'UTF8')), 'hex'), null, now() + interval '1 hour')`,
      [subject],
    );
    expect((await post('business', token)).text).toBe(expected);
    expect(await ended(session), 'the route ends nothing on the helper’s refusal').toBe(false);
    await world.db.admin.execute(
      `delete from ops.ended_subject_sessions where subject_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')`,
      [subject],
    );
    expect((await post('business', token)).body).toEqual({ answer: 'business', key: 'alpha' });
    // An open reset.
    const resetting = `reset-${randomUUID()}`;
    await memberIn('alpha', resetting);
    await world.db.admin.execute(
      `insert into ops.subject_resets (id, subject_digest)
       values ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex'))`,
      [randomUUID(), resetting],
    );
    expect((await post('business', await tokenFor(resetting))).text).toBe(expected);
    expect(seen).toEqual([]);
  });

  it('12. business, factor and abandon set no cookie and read none; a cross-site post and a missing CSRF header are refused', async () => {
    const token = await tokenFor(world.mia.subject);
    for (const route of ['business', 'factor', 'abandon'] as const) {
      // A session cookie and no bearer: nothing is read from it.
      // oxlint-disable-next-line no-await-in-loop
      const cookieOnly = await post(
        route,
        undefined,
        { code: '123456' },
        {
          ...OWN_PAGES,
          cookie: `ops-astro-session-${'a'.repeat(32)}=${token}`,
          'x-ops-astro-session': 'a'.repeat(32),
        },
      );
      expect(cookieOnly.setCookie, route).toBeNull();
      expect(cookieOnly.body['key'], route).toBeUndefined();
      const { 'x-ops-astro-csrf': _csrf, ...noCsrf } = OWN_PAGES;
      for (const headers of [
        noCsrf,
        { ...OWN_PAGES, 'sec-fetch-site': 'cross-site' },
        { ...OWN_PAGES, 'sec-fetch-site': 'same-site' },
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        const refused = await post(route, token, { code: '123456' }, headers);
        expect([refused.status, refused.body['code']], route).toEqual([403, 'AUTH_CROSS_SITE']);
        expect(refused.setCookie, route).toBeNull();
      }
    }
    expect(
      await ended(
        (
          JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
            session_id: string;
          }
        ).session_id,
      ),
    ).toBe(false);
  });

  it('13. no business gets the wrong-password answer and ends the session once; a second abandon calls the provider no second time; an abandon that cannot commit answers unavailable and claims nothing', async () => {
    const stranger = `stranger-${randomUUID()}`;
    const session = randomUUID();
    const token = await tokenFor(stranger, session);
    expect((await post('business', token)).text).toBe(await refusal());
    expect(await ended(session)).toBe(true);
    expect(seen.filter((each) => each.route === LOGOUT)).toHaveLength(1);
    expect((await post('business', token)).text).toBe(await refusal());
    expect((await post('abandon', token)).body).toEqual({ ok: true });
    expect(seen.filter((each) => each.route === LOGOUT)).toHaveLength(1);

    // Abandon after the code step ends the upgraded token's session too: one session id.
    const upgraded = randomUUID();
    const aal1 = await tokenFor(world.mia.subject, upgraded);
    const aal2 = await tokenFor(world.mia.subject, upgraded, { aal: 'aal2', totp: now() });
    expect((await post('abandon', aal1)).body).toEqual({ ok: true });
    expect((await post('business', aal2)).text).toBe(await refusal());

    // An abandon whose local ending cannot commit.
    const broken = build({
      transaction: () => Promise.reject(new Error('the sign-in login is unreachable')),
    });
    const unreached = randomUUID();
    const answer = await post(
      'abandon',
      await tokenFor(world.mia.subject, unreached),
      {},
      OWN_PAGES,
      '',
      broken,
    );
    expect(answer.status).toBe(503);
    expect(await ended(unreached)).toBe(false);
  });

  it('14. a late abandon for attempt one does not end attempt two or another tab’s session', async () => {
    const one = await tokenFor(world.mia.subject, randomUUID());
    const twoSession = randomUUID();
    const two = await tokenFor(world.mia.subject, twoSession);
    expect((await post('business', two)).body).toEqual({ answer: 'business', key: 'alpha' });
    expect((await post('abandon', one)).body).toEqual({ ok: true });
    expect(await ended(twoSession)).toBe(false);
    expect((await post('business', two)).body).toEqual({ answer: 'business', key: 'alpha' });
    expect(await served(two)).toBe(200);
  });

  it('15. the session helper runs as the application role in the one business: no reset, an open reset and a settled reset are judged as the door judges them', async () => {
    const cases: [string, string][] = [];
    const none = `nores-${randomUUID()}`;
    await memberIn('alpha', none);
    cases.push(['no reset rows', none]);
    const open = `openres-${randomUUID()}`;
    await memberIn('alpha', open);
    await world.db.admin.execute(
      `insert into ops.subject_resets (id, subject_digest)
       values ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex'))`,
      [randomUUID(), open],
    );
    cases.push(['open reset', open]);
    const settled = `settled-${randomUUID()}`;
    await memberIn('alpha', settled);
    await world.db.admin.execute(
      `insert into ops.subject_resets (id, subject_digest, settled_at)
       values ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex'), now() - interval '5 minutes')`,
      [randomUUID(), settled],
    );
    cases.push(['settled reset', settled]);
    for (const [label, subject] of cases) {
      // oxlint-disable-next-line no-await-in-loop
      const signIn = await post('business', await tokenFor(subject));
      // oxlint-disable-next-line no-await-in-loop
      const door = await doorAdmits(await tokenFor(subject));
      expect(signIn.status === 200, `${label}: sign-in ${signIn.status}, door ${door}`).toBe(door);
    }
    // The sign-in role holds none of what the helper reads.
    const [granted] = await world.db.admin.execute<{ readonly reads: boolean }>(
      `select has_table_privilege('ops_astro_sign_in', 'ops.subject_resets', 'select')
           or has_table_privilege('ops_astro_sign_in', 'ops.ended_subject_sessions', 'select')
           or has_table_privilege('ops_astro_sign_in', 'public.memberships', 'select') as reads`,
    );
    expect(granted?.reads).toBe(false);
  });

  it('#2712: a client login with shares at one client of one business lands in that business; with its shares revoked it gets the wrong-password refusal', async () => {
    const subject = `client-login-${randomUUID()}`;
    const clientId = randomUUID();
    await addClient(world.db.app, world.alpha, clientId, world.ada as never);
    const grantId = randomUUID();
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      const personId = await insertPerson(tx, 'client-contact');
      const actorId = await insertActor(tx, personId);
      await insertMapping(
        tx,
        await insertLogin(tx, subject),
        personId,
        world.ada.actorId as string,
      );
      await tx.query(
        `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
                                    collection, action, granted_by_actor_id)
         values ($1, $2, 'person', $3, 'party', $4, 'client', 'read', $5)`,
        [tx.businessId, grantId, personId, clientId, world.ada.actorId],
      );
      return actorId;
    });
    const answer = await post('business', await tokenFor(subject));
    expect(answer.body).toEqual({ answer: 'business', key: 'alpha' });
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await tx.query(
        'update public.grants set revoked_at = now() where business_id = $1 and id = $2',
        [tx.businessId, grantId],
      );
    });
    const session = randomUUID();
    const revoked = await post('business', await tokenFor(subject, session));
    expect(revoked.text).toBe(await refusal());
    expect(keyOf(revoked)).toBeUndefined();
    expect(await ended(session)).toBe(true);
  });

  it('17. with no sign-in login configured the three routes answer unavailable and the rest is served', async () => {
    const bare = build(undefined);
    const token = await tokenFor(world.mia.subject);
    for (const route of ['business', 'factor', 'abandon'] as const) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await post(
        route,
        token,
        route === 'factor' ? { code: '123456' } : {},
        OWN_PAGES,
        '',
        bare,
      );
      expect(answer.status, route).toBe(503);
      expect(answer.body['refused'], route).toBeUndefined();
    }
    const read = await bare.fetch(
      new Request('http://api.test/api/b/alpha/session/capabilities', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: '{}',
      }),
    );
    expect(read.status).toBe(200);
    expect(api).toBeDefined();
  });
});
