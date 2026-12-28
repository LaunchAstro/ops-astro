// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: sign-in with no business field (#2717), its session rules and abandon: an ended session or an open reset is refused with nothing ended of the server's own, no cookie is set or read, a dead end ends the half-made session once and abandon ends only its own, the session helper runs as the application role, a client login lands by its shares, and with no sign-in login the routes answer unavailable
//
// #1999 PR 1 (#2717): sign-in finds the login's one business on the server,
// the second half: proofs 10 and 12 to 15, #2712's client login, and 17. The
// first half is sign-in-finds-the-one-business.test.ts. Each drives the real
// route with a signed token and reads what left the server and what the
// database holds afterwards.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { addClient } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import {
  doorAdmits,
  api,
  build,
  ended,
  memberIn,
  OWN_PAGES,
  post,
  seen,
  served,
  tokenFor,
  useSignInWorld,
  world,
} from './sign-in-world.ts';

useSignInWorld('signin1999b');

const LOGOUT = 'POST /logout?scope=local';

/** The one refusal every unverified or unadmitted sign-in gets: a missing bearer's bytes. */
const refusal = async (): Promise<string> => (await post('business')).text;

const keyOf = (answer: { readonly body: Record<string, unknown> }): unknown => answer.body['key'];

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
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

    // Abandon after the code step, with the token that step returns: sign-in-code-step.test.ts.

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
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
  it('a client login with shares at one client of one business lands in that business; with its shares revoked it gets the wrong-password refusal', async () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in finds the one business', () => {
  it('17. with no sign-in login configured the three routes answer unavailable and the rest is served', async () => {
    const bare = build();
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
