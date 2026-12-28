// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a renewal held at the provider while a sign-out, an access ending or a password reset commits: the ending never waits, the renewal is refused and its minted token refused at the door; two tabs rotate once; a renewable cookie given back after its token expired ends the session
//
// A renewal in flight, held at the provider, while an ending commits on its
// own connection: a sign-out, the person's access ended, a password reset.
// The ending never waits for the renewal; the renewal is refused once the
// provider answers, and the token the provider minted meanwhile is refused at
// the door. An ending that committed first refuses the renewal before the
// provider is asked. Two tabs renewing the same session at once rotate it
// once and both get the one new token. A renewable cookie given back at
// sign-out ends the session like a sign-out, even after the door refused the
// sign-out for an expired token, so no copy of it renews. Steps are ordered by what the provider
// stand-in and the database report, never by a sleep.

import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { RENEW_PATH } from '../../apps/api/auth/renewal.ts';
import type { FactorSession, ProviderAnswer } from '../../packages/core-commands/src/index.ts';
import {
  openResetWindow,
  settleResetWindow,
} from '../../packages/core-records/src/identity/sessions.ts';
import { digestOf, keepVerified } from '../../packages/core-records/src/index.ts';
import { signBearer } from '../support/sign-in.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import { gate } from '../support/lock-waits.ts';
import { ended, rowOf } from './renewal-rows.ts';
import {
  adopted,
  asked,
  asOwner,
  cookieHeaders,
  giveBack,
  memberOf,
  now,
  provideWith,
  read,
  servedTo,
  renew,
  renewedToken,
  rotateAtProvider,
  sealer,
  send,
  useRenewalWorld,
  world,
  type Answered,
} from './renewal-world.ts';

useRenewalWorld('renewalc');

/** Waits until `done` holds, looking every 10 ms, for at most 5 seconds. */
async function until(done: () => boolean, what: string): Promise<void> {
  for (let look = 0; look < 500; look += 1) {
    if (done()) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`never: ${what}`);
}

/** `work`, or a failure naming `what` when it has not settled within 5 seconds. */
async function within<T>(work: Promise<T>, what: string): Promise<T> {
  return await Promise.race([
    work,
    delay(5000).then(() => {
      throw new Error(`${what} waited on the renewal`);
    }),
  ]);
}

/**
 * The provider held: each refresh waits for the gate, then rotates as GoTrue
 * does. Answers the gate and what the provider minted.
 */
function heldProvider(): {
  readonly release: () => void;
  readonly minted: () => string | undefined;
} {
  const held = gate();
  let minted: string | undefined;
  provideWith(async (refreshToken): Promise<ProviderAnswer<FactorSession>> => {
    await held.promise;
    const answer = await rotateAtProvider(refreshToken);
    if (answer.ok) minted = answer.value.accessToken;
    return answer;
  });
  return { release: held.release, minted: () => minted };
}

type Ending =
  | 'a sign-out'
  | 'the renewable cookie given back'
  | 'the person’s access ended'
  | 'a password reset';

const ENDINGS: readonly [Ending, string][] = [
  ['a sign-out', 'AUTH_SESSION_EXPIRED'],
  ['the renewable cookie given back', 'AUTH_SESSION_EXPIRED'],
  ['the person’s access ended', 'AUTH_ACCESS_ENDED'],
  ['a password reset', 'AUTH_SESSION_EXPIRED'],
];

/** Endings that end the provider session itself, in every business. */
const ENDS_THE_SESSION: ReadonlySet<Ending> = new Set([
  'a sign-out',
  'the renewable cookie given back',
]);

/** Commit `ending` for the session, on connections of its own. */
async function commit(
  ending: Ending,
  session: { readonly token: string; readonly subject: string; readonly personId: string },
): Promise<void> {
  if (ending === 'a sign-out') {
    const out = await send(
      personPath('alpha', '/account/sessions/sign-out'),
      cookieHeaders(session.token),
      {},
    );
    expect(out.status, out.text).toBe(200);
  } else if (ending === 'the renewable cookie given back') {
    const given = await giveBack(session.token);
    expect(given.status, given.text).toBe(200);
  } else if (ending === 'the person’s access ended') {
    const result = (await asOwner('access.end', { holderId: session.personId })) as {
      readonly refused?: boolean;
    };
    expect(result.refused, JSON.stringify(result)).not.toBe(true);
  } else {
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await settleResetWindow(tx, await openResetWindow(tx, session.subject));
    });
  }
}

async function adoptedMember() {
  const who = await memberOf();
  const session = await adopted({ subject: who.subject });
  return { ...session, personId: who.personId };
}

describe.skipIf(serverUrl === undefined)('a renewal racing an ending', () => {
  it.each(ENDINGS)(
    'a renewal held at the provider while %s commits is refused, and the token minted meanwhile is refused at the door',
    async (ending, code) => {
      const session = await adoptedMember();
      const provider = heldProvider();
      const renewing = renew(session.token, { inputSecondsAgo: 0 });
      await until(() => asked.length === 1, 'the renewal reached the provider');

      await within(commit(ending, session), ending);
      provider.release();
      const renewed = await renewing;

      expect(renewed.code, renewed.text).toBe(code);
      expect(renewedToken(renewed)).toBeUndefined();
      const minted = provider.minted();
      expect(minted).toBeDefined();
      expect((await read(minted ?? '')).code).toBe(code);
      expect((await read(session.token)).code).toBe(code);
      if (ENDS_THE_SESSION.has(ending)) expect(await ended(session.sessionId)).toBe(true);
    },
  );

  it.each(ENDINGS)(
    'after %s commits, the renewal is refused before the provider is asked',
    async (ending, code) => {
      const session = await adoptedMember();
      await commit(ending, session);
      const renewed = await renew(session.token);
      expect(renewed.code, renewed.text).toBe(code);
      expect(asked).toEqual([]);
    },
  );
});

describe.skipIf(serverUrl === undefined)('two tabs renewing at once', () => {
  it('two tabs renewing the same session at once rotate it once and both get the one new token', async () => {
    const session = await adoptedMember();
    const provider = heldProvider();
    const first = renew(session.token);
    const second = renew(session.token);
    await until(() => asked.length === 2, 'both tabs reached the provider');
    provider.release();
    const answers: Answered[] = await Promise.all([first, second]);

    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    const tokens = answers.map((a) => renewedToken(a));
    expect(tokens[0]).toBeDefined();
    expect(tokens[1]).toBe(tokens[0]);
    // Rotated once: the token both tabs held is the one before the new one.
    expect((await rowOf(session.sessionId))?.previous_digest).toBe(digestOf(session.token));
    expect(await servedTo(tokens[0] ?? '')).toBe('ok');
    expect(await ended(session.sessionId)).toBe(false);
  });

  it('two tabs at the provider while a sign-out commits are both refused', async () => {
    const session = await adoptedMember();
    const provider = heldProvider();
    const first = renew(session.token);
    const second = renew(session.token);
    await until(() => asked.length === 2, 'both tabs reached the provider');
    await within(commit('a sign-out', session), 'a sign-out');
    provider.release();
    const answers = await Promise.all([first, second]);
    expect(answers.map((a) => a.code)).toEqual(['AUTH_SESSION_EXPIRED', 'AUTH_SESSION_EXPIRED']);
    expect(answers.map((a) => renewedToken(a))).toEqual([undefined, undefined]);
    expect(await ended(session.sessionId)).toBe(true);
  });
});

describe.skipIf(serverUrl === undefined)('a renewal at the provider holds nothing', () => {
  it('another person’s read is served while a renewal waits on the provider', async () => {
    const session = await adoptedMember();
    const other = await adoptedMember();
    const provider = heldProvider();
    const renewing = renew(session.token);
    await until(() => asked.length === 1, 'the renewal reached the provider');
    expect(await within(servedTo(other.token), 'another read')).toBe('ok');
    provider.release();
    expect((await renewing).status).toBe(200);
  });

  it('a factor verify that moves the session meanwhile drops the renewal’s answer and ends nothing', async () => {
    const session = await adoptedMember();
    const held = gate();
    provideWith(async () => {
      await held.promise;
      return { ok: false, fault: 'refused' };
    });
    const renewing = renew(session.token);
    await until(() => asked.length === 1, 'the renewal reached the provider');
    const stepped = await signBearer({ ...session.claims, aal: 'aal2' });
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await keepVerified(
        tx,
        session.sessionId,
        session.subject,
        {
          accessToken: stepped,
          refreshToken: 'refresh-after-the-step-up',
        },
        sealer,
      );
    });
    held.release();
    const renewed = await renewing;
    expect(renewed.status, renewed.text).toBe(200);
    expect(renewedToken(renewed)).toBeUndefined();
    expect(await ended(session.sessionId)).toBe(false);
    expect((await rowOf(session.sessionId))?.refresh_token).toBe('refresh-after-the-step-up');
  });
});

it.skipIf(serverUrl === undefined)(
  'the renewal path is on the person prefix, where the cookie is sent',
  () => {
    expect(personPath('alpha', RENEW_PATH)).toBe('/api/b/alpha/account/sessions/renew');
  },
);

it.skipIf(serverUrl === undefined)(
  'a sign-out the door refuses for an expired token, then the cookie given back, ends the session and no copy renews',
  async () => {
    const session = await adopted({ exp: now() - 60 });
    const signOut = await send(
      personPath('alpha', '/account/sessions/sign-out'),
      cookieHeaders(session.token),
      {},
    );
    expect(signOut.code).toBe('AUTH_SESSION_EXPIRED');
    expect(await ended(session.sessionId)).toBe(false);

    const given = await giveBack(session.token);
    expect(given.status, given.text).toBe(200);
    expect(
      given.setCookies.some((c) => c.startsWith('ops-astro-session-r-') && /Max-Age=0/u.test(c)),
    ).toBe(true);
    expect(await ended(session.sessionId)).toBe(true);
    expect(await rowOf(session.sessionId)).toBeUndefined();

    const copy = await renew(session.token, { inputSecondsAgo: 0 });
    expect(copy.code).toBe('AUTH_SESSION_EXPIRED');
    expect(asked).toHaveLength(0);
  },
);
