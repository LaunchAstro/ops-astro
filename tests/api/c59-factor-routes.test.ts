// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: its reason is in tests/db/suites-history.json
//
// C59: a person's own second factor through the real API, against a stand-in
// sign-in provider on a loopback port (`c59-factor-routes-world.ts`): first
// enrolment, two tabs enrolling at once, and a factor changed. The hostile
// provider, the lockout, the canary and the isolation cases are in
// `c59-factor-routes-hostile.test.ts`.

import { Buffer } from 'node:buffer';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  act,
  build,
  CANARY,
  clientA,
  clientB,
  clientD,
  closeRoutes,
  eventsFor,
  factorOf,
  fresh,
  GOOD,
  GOOD_TOTP,
  json,
  now,
  openRoutes,
  type Reply,
  type Seen,
  tokenFor,
  world,
} from './c59-factor-routes-world.ts';
import { gotrueQrSvg } from './gotrue-qr-svg.ts';

/** The browser's form of GoTrue's raw SVG QR: what the API hands on. */
const asDataUri = (svg: string): string =>
  `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;

/** An enrol's answer as the browser draws it: the QR's SVG, and the secret. */
const drawn = (body: Readonly<Record<string, unknown>>): string =>
  `${Buffer.from(String(body['qrCode']).split(',')[1] ?? '', 'base64').toString('utf8')} ${String(body['secret'])}`;

let replies: Record<string, Reply> = { ...GOOD };
let seen: Seen[] = [];

beforeAll(async () => {
  if (serverUrl === undefined) return;
  await openRoutes('c59r', {
    replies: () => replies,
    saw: (request) => {
      seen.push(request);
    },
  });
}, 60_000);

afterEach(() => {
  replies = { ...GOOD };
  seen = [];
});

afterAll(async () => {
  if (serverUrl === undefined) return;
  await closeRoutes();
});

describe.skipIf(serverUrl === undefined)(
  'C59 a person’s own second factor, through the API',
  () => {
    it('C59 first enrolment: a stale password sign-in is refused and the provider is never asked', async () => {
      const stale = await tokenFor(world.mia.subject, { aal: 'aal1', password: now() - 3601 });
      const answer = await act('enrol', stale);
      expect(answer.status).toBe(403);
      expect(answer.code).toBe('FRESH_SIGN_IN_REQUIRED');
      expect(seen).toEqual([]);
      expect(await factorOf(world.mia)).toBeUndefined();
      expect((await eventsFor('account.factor_enrol')).at(-1)).toEqual({
        outcome: 'refused',
        refusal_code: 'FRESH_SIGN_IN_REQUIRED',
      });
    });

    it('C59 first enrolment: a fresh password sign-in with no factor enrols, and the first code completes it', async () => {
      const token = await fresh(world.mia);
      const enrolled = await act('enrol', token);
      expect(enrolled.status).toBe(200);
      expect(enrolled.body).toMatchObject({ factorId: 'factor-one', secret: CANARY });
      expect(seen.map((request) => request.route)).toEqual(['POST /factors']);
      expect(seen[0]?.authorization).toBe(`Bearer ${token}`);
      expect(await factorOf(world.mia)).toMatchObject({ status: 'unverified' });

      // One event for the act, written with its record after the provider
      // answered; the check before the call recorded nothing, having done nothing.
      const enrolEvents = await eventsFor('account.factor_enrol');
      expect(enrolEvents.filter((event) => event.outcome === 'applied')).toHaveLength(1);

      const verified = await act('verify', token, { code: '123456' });
      expect(verified.status).toBe(200);
      expect(verified.body).toMatchObject({ accessToken: 'aal2-access-token' });
      expect(await factorOf(world.mia)).toMatchObject({ status: 'verified' });
      expect((await eventsFor('account.factor_verify')).at(-1)).toEqual({
        outcome: 'applied',
        refusal_code: null,
      });
    });

    it('C59 first enrolment: a person who already has a verified factor is refused a second one', async () => {
      const answer = await act('enrol', await fresh(world.mia));
      expect(answer.status).toBe(409);
      expect(answer.code).toBe('FACTOR_ALREADY_ENROLLED');
      expect(seen).toEqual([]);
    });
  },
);

describe.skipIf(serverUrl === undefined)(
  'C59 a person’s own second factor, through the API',
  () => {
    it('C59 first enrolment: two people enrolling at once each get only their own full-size answer', async () => {
      const [tokenA, tokenB] = [await fresh(clientA), await fresh(clientB)];
      const own = {
        [`Bearer ${tokenA}`]: {
          id: 'factor-person-a',
          qr: gotrueQrSvg(330_000, 'person-a'),
          secret: 'SECRETA',
        },
        [`Bearer ${tokenB}`]: {
          id: 'factor-person-b',
          qr: gotrueQrSvg(330_000, 'person-b'),
          secret: 'SECRETB',
        },
      };
      // The provider answers neither until it holds both, then the later asker first.
      const held: Array<() => void> = [];
      replies['POST /factors'] = (request, response) => {
        const issued = own[request.headers.authorization ?? ''];
        const totp = { qr_code: issued?.qr, secret: issued?.secret, uri: 'otpauth://totp/x' };
        held.push(() => json(200, { id: issued?.id, type: 'totp', totp })(request, response, ''));
        if (held.length === 2) for (const release of held.toReversed()) release();
      };
      const [a, b] = await Promise.all([act('enrol', tokenA), act('enrol', tokenB)]);

      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(a.body).toEqual({
        factorId: 'factor-person-a',
        qrCode: asDataUri(gotrueQrSvg(330_000, 'person-a')),
        secret: 'SECRETA',
        uri: 'otpauth://totp/x',
      });
      expect(b.body).toEqual({
        factorId: 'factor-person-b',
        qrCode: asDataUri(gotrueQrSvg(330_000, 'person-b')),
        secret: 'SECRETB',
        uri: 'otpauth://totp/x',
      });
      // Read as the browser reads it: neither answer carries any of the other's.
      expect(drawn(a.body)).not.toMatch(/person-b|SECRETB/u);
      expect(drawn(b.body)).not.toMatch(/person-a|SECRETA/u);
      expect(await factorOf(clientA)).toMatchObject({
        providerFactorId: 'factor-person-a',
      });
      expect(await factorOf(clientB)).toMatchObject({
        providerFactorId: 'factor-person-b',
      });
    });
  },
);

/** The applied `account.factor_enrol` events so far. */
const appliedOf = async (): Promise<number> =>
  (await eventsFor('account.factor_enrol')).filter((event) => event.outcome === 'applied').length;

describe.skipIf(serverUrl === undefined)(
  'C59 a person’s own second factor, through the API',
  () => {
    it('C59 two enrolments at once: the later record is refused, and one live factor remains', async () => {
      // Both requests pass the check before the provider call, and the provider
      // answers neither until it holds both, so both record steps run together.
      const held: Array<() => void> = [];
      let issued = 0;
      replies['POST /factors'] = (_request, response) => {
        issued += 1;
        const id = `factor-race-${issued}`;
        held.push(() => json(200, { id, type: 'totp', totp: GOOD_TOTP })(_request, response, ''));
        if (held.length === 2) for (const release of held) release();
      };
      // Two connections, as a server with a wider pool has: on one connection
      // the transactions queue and the race cannot happen.
      const wide = connect(world.db.appUrl, { source: 'runtime', max: 2 });
      const token = await fresh(clientD);
      const via = build(undefined, '', wide);
      const appliedBefore = await appliedOf();
      const orphanedBefore = (await eventsFor('account.factor_orphaned')).length;
      const [first, second] = await Promise.all([
        act('enrol', token, {}, via),
        act('enrol', token, {}, via),
      ]).finally(async () => await wide.close());

      // The one recorded second finds a factor that was not live when it began,
      // so it is refused and the first stays the target (Sol F1-FIX1 criterion 5).
      expect([first.status, second.status].toSorted()).toEqual([200, 409]);
      expect((first.status === 409 ? first : second).code).toBe('VERSION_STALE');
      const rows = await world.db.app.withBusiness(world.alpha, (tx) =>
        tx.query<{ readonly provider_factor_id: string; readonly status: string }>(
          `select provider_factor_id, status from public.second_factors
            where person_id = $1 order by enrolled_at, provider_factor_id`,
          [clientD.personId],
        ),
      );
      // The refused enrolment writes no row: one live factor, nothing ended.
      expect(rows.map((row) => row.status)).toEqual(['unverified']);
      expect(await factorOf(clientD)).toMatchObject({ status: 'unverified' });
      expect((await appliedOf()) - appliedBefore).toBe(1);
      // The refused enrolment's provider factor is reported as an orphan.
      expect((await eventsFor('account.factor_orphaned')).length - orphanedBefore).toBe(1);
    });
  },
);

describe.skipIf(serverUrl === undefined)(
  'C59 a person’s own second factor, through the API',
  () => {
    it('C59 factor change: removing needs the current code, entered for that change', async () => {
      const token = await fresh(world.mia);

      const bare = await act('remove', token, {});
      expect(bare.code).toBe('COMMAND_BODY_INVALID');
      expect(seen).toEqual([]);

      replies['POST /factors/factor-one/verify'] = json(422, {
        code: 422,
        msg: 'Invalid TOTP code',
      });
      const wrong = await act('remove', token, { code: '000000' });
      expect(wrong.status).toBe(422);
      expect(wrong.code).toBe('SECOND_FACTOR_INVALID');
      expect(seen.map((request) => request.route)).not.toContain('DELETE /factors/factor-one');
      expect(await factorOf(world.mia)).toMatchObject({ status: 'verified' });
      expect((await eventsFor('account.factor_remove')).at(-1)).toEqual({
        outcome: 'refused',
        refusal_code: 'SECOND_FACTOR_INVALID',
      });

      replies = { ...GOOD };
      seen = [];
      const removed = await act('remove', token, { code: '123456' });
      expect(removed.status).toBe(200);
      // The removal is made with the aal2 session the code just gave, not the
      // password-only bearer the request arrived with.
      const deletion = seen.find((request) => request.route === 'DELETE /factors/factor-one');
      expect(deletion?.authorization).toBe('Bearer aal2-access-token');
      expect(await factorOf(world.mia)).toBeUndefined();
      // The person row's mirror follows the factor rows: no verified factor
      // left, so a sign-in without one is enough again.
      const mirrored = await world.db.app.withBusiness(world.alpha, (tx) =>
        tx.query<{ readonly on: boolean }>(
          'select second_factor_verified as on from public.people where id = $1',
          [world.mia.personId],
        ),
      );
      expect(mirrored[0]?.on).toBe(false);
    });
  },
);
