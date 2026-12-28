// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: the API door and the carriage join answer alike for every kind of session: fresh, ended, reset, factor, 12 hours, clock skew
//
// One set of sessions, each judged twice: by the API's door (the verifier on a
// signed token, then login resolution's `standingOf`) and by the carriage
// join on the same claims. Each must answer alike: fresh, signed out, ended
// with the login's other sessions, inside and after a reset, password-only
// with and without a verified factor, the second factor given, refreshed
// past its 12 hours, and either side of the minute of clock skew. A session
// adopted for renewal is judged by its idle rule on both sides: served past
// its 12 hours while it is used, refused after 8 hours with no input.

import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSupabaseVerifiers } from '../../apps/api/auth/supabase.ts';
import { standingOf } from '../../packages/core-records/src/identity/login-resolution.ts';
import { createRenewalSealer } from '../../packages/core-records/src/identity/renewal-sealing.ts';
import { adopt } from '../../packages/core-records/src/identity/renewals.ts';
import {
  recordFactorEnrolled,
  recordFactorVerified,
} from '../../packages/core-records/src/identity/second-factor.ts';
import {
  endOtherSeenSessions,
  endProviderSession,
  openResetWindow,
  settleResetWindow,
} from '../../packages/core-records/src/identity/sessions.ts';
import type { VerifiedSubject } from '../../packages/core-records/src/identity/verified-subject.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase } from '../support/realtime-database.ts';
import { signBearer, TEST_ISSUER, testSignIn } from '../support/sign-in.ts';
import { callTopic, carriageBusiness, mayJoin, type CarriageBusiness } from './carriage-fixture.ts';

type Database = Awaited<ReturnType<typeof createRealtimeDatabase>>;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** Claims as GoTrue signs them, for `sub`'s session first signed in at `signedInAt`. */
function claimsOf(
  sub: string,
  sessionId: string,
  signedInAt: number,
  secondFactorAt?: number,
): Record<string, unknown> {
  const now = nowSeconds();
  const amr = [{ method: 'password', timestamp: signedInAt }];
  return {
    sub,
    aud: 'authenticated',
    iss: TEST_ISSUER,
    role: 'authenticated',
    session_id: sessionId,
    iat: now,
    exp: now + 600,
    aal: secondFactorAt === undefined ? 'aal1' : 'aal2',
    amr:
      secondFactorAt === undefined ? amr : [...amr, { method: 'totp', timestamp: secondFactorAt }],
  };
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the door and the join judge a session alike',
  // oxlint-disable-next-line max-lines-per-function -- one database, one business per kind of ending
  () => {
    let db: Database;
    const verifiers = createSupabaseVerifiers(testSignIn(TEST_ISSUER));
    const verify = verifiers.verify;
    const door = new Hono();
    door.get('/', async (c) => c.json({ verdict: await verify(c.req) }));

    beforeAll(async () => {
      db = await createRealtimeDatabase('door_join_parity');
    }, 180_000);
    afterAll(async () => await db?.drop());

    /** The door's answer and the join's on the same claims, for `world`'s owner on its call. */
    async function both(
      world: CarriageBusiness,
      claims: Record<string, unknown>,
      renewable = false,
    ): Promise<{ readonly door: boolean; readonly join: boolean }> {
      const token = await signBearer(claims);
      // A renewable cookie's token is verified as the door verifies that cookie.
      const verdict = renewable
        ? ((await verifiers.renewal(token)) ?? 'refused')
        : (
            (await (
              await door.request('/', { headers: { authorization: `Bearer ${token}` } })
            ).json()) as { verdict: VerifiedSubject | string }
          ).verdict;
      const admitted =
        typeof verdict !== 'string' &&
        'actorId' in
          (await db.app.withBusiness(world.id, (tx) => standingOf(tx, verdict, 'required')));
      return {
        door: admitted,
        join: await mayJoin(db.admin, callTopic(world.id, world.callId), claims),
      };
    }

    const alike = async (
      world: CarriageBusiness,
      claims: Record<string, unknown>,
      admitted: boolean,
      renewable = false,
    ): Promise<void> => {
      expect(await both(world, claims, renewable)).toEqual({ door: admitted, join: admitted });
    };

    it('a session adopted for renewal: past its 12 hours while used, and after 8 idle hours', async () => {
      const world = await carriageBusiness(db.app, 'parityrenew');
      const owner = world.owner.sub;
      const sessionId = randomUUID();
      const claims = claimsOf(owner, sessionId, nowSeconds() - 43_200 - 600);
      const token = await signBearer(claims);
      await db.app.withBusiness(world.id, async (tx) => {
        await adopt(
          tx,
          sessionId,
          owner,
          token,
          'refresh-kept',
          createRenewalSealer(randomBytes(32)),
        );
      });
      await alike(world, claims, true, true);
      await db.admin.execute(
        `update ops.session_renewals set active_at = clock_timestamp() - interval '8 hours 1 second'
          where session_id = $1::uuid`,
        [sessionId],
      );
      await alike(world, claims, false, true);
      // Not adopted, the same first sign-in keeps the 12 hours on both sides.
      await alike(world, claimsOf(owner, randomUUID(), nowSeconds() - 43_200 - 600), false, true);
    });

    it('a session adopted for renewal and in use: served long past its first sign-in, with no fixed end', async () => {
      const world = await carriageBusiness(db.app, 'paritycap');
      const owner = world.owner.sub;
      const adoptedAt = async (signedIn: number): Promise<Record<string, unknown>> => {
        const sessionId = randomUUID();
        const claims = claimsOf(owner, sessionId, signedIn);
        const token = await signBearer(claims);
        const sealer = createRenewalSealer(randomBytes(32));
        await db.app.withBusiness(world.id, async (tx) => {
          await adopt(tx, sessionId, owner, token, 'refresh-kept', sealer);
        });
        return claims;
      };
      await alike(world, await adoptedAt(nowSeconds() - 604_800 + 600), true, true);
      await alike(world, await adoptedAt(nowSeconds() - 604_800 - 1), true, true);
      await alike(world, await adoptedAt(nowSeconds() - 30 * 86_400), true, true);
    });

    it('fresh, the 12 hours, and the minute of clock skew', async () => {
      const world = await carriageBusiness(db.app, 'paritylimit');
      const now = nowSeconds();
      const owner = world.owner.sub;
      await alike(world, claimsOf(owner, randomUUID(), now), true);
      await alike(world, claimsOf(owner, randomUUID(), now - 43_200 + 10), true);
      await alike(world, claimsOf(owner, randomUUID(), now - 43_200 - 10), false);
      await alike(world, claimsOf(owner, randomUUID(), now + 50), true);
      await alike(world, claimsOf(owner, randomUUID(), now + 70), false);
    });

    it('signed out, and the login’s other sessions ended', async () => {
      const world = await carriageBusiness(db.app, 'parityended');
      const owner = world.owner.sub;
      const before = nowSeconds() - 300;
      const [out, kept, other] = [randomUUID(), randomUUID(), randomUUID()];
      await alike(world, claimsOf(owner, out, before), true);
      await db.app.withBusiness(world.id, async (tx) => await endProviderSession(tx, out));
      await alike(world, claimsOf(owner, out, before), false);
      await db.app.withBusiness(world.id, async (tx) => {
        await endOtherSeenSessions(tx, world.owner.person, kept, 'end_others', owner);
      });
      await alike(world, claimsOf(owner, other, before), false);
      await alike(world, claimsOf(owner, kept, before), true);
    });

    it('inside a reset, and signed in after it settled', async () => {
      const world = await carriageBusiness(db.app, 'parityreset');
      const owner = world.owner.sub;
      const before = nowSeconds() - 300;
      const window = await db.app.withBusiness(world.id, (tx) => openResetWindow(tx, owner));
      await alike(world, claimsOf(owner, randomUUID(), before), false);
      await db.app.withBusiness(world.id, (tx) => settleResetWindow(tx, window));
      await alike(world, claimsOf(owner, randomUUID(), before), false);
      await alike(world, claimsOf(owner, randomUUID(), nowSeconds() + 5), true);
    });

    it('password-only with and without a verified factor, and the factor given', async () => {
      const world = await carriageBusiness(db.app, 'parityfactor');
      const owner = world.owner.sub;
      const now = nowSeconds();
      await alike(world, claimsOf(owner, randomUUID(), now), true);
      await db.app.withBusiness(world.id, async (tx) => {
        const factor = await recordFactorEnrolled(tx, {
          personId: world.owner.person,
          subject: owner,
          provider: 'supabase',
          providerFactorId: randomUUID(),
        });
        await recordFactorVerified(tx, {
          personId: world.owner.person,
          factorId: factor.id,
          subject: owner,
        });
      });
      await alike(world, claimsOf(owner, randomUUID(), now), false);
      await alike(world, claimsOf(owner, randomUUID(), now, now), true);
    });
  },
);
