// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a renewal judges the login in the business its path names, as the door does there: a business the person is not in refuses it before the provider is asked and ends nothing; one login in two businesses whose access in alpha ended renews through bravo alone
//
// The kept session belongs to the provider's login, not to a business: the
// renewal judges the login in the business its path names, as the door does
// there. A renewal through a business the person is not in is refused before
// the provider is asked, and ends nothing. For one login in two businesses,
// once its access in alpha ends, a renewal through alpha is refused and one
// through bravo renews; the token it mints is served in bravo and refused in
// alpha, as every token of that login now is.

import { expect, it } from 'vitest';
import { RENEW_PATH } from '../../apps/api/auth/renewal.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import {
  insertActor,
  insertLogin,
  insertMapping,
  insertMembership,
  insertPerson,
} from '../identity/fixture.ts';
import { ended, rowOf } from './renewal-rows.ts';
import {
  adopted,
  asked,
  asOwner,
  cookieHeaders,
  memberOf,
  renewedToken,
  send,
  servedIn,
  useRenewalWorld,
  world,
  type Answered,
} from './renewal-world.ts';

useRenewalWorld('renewalbiz');

/** A renewal of the tab's cookie through `businessKey`'s path. */
const renewAt = async (businessKey: string, token: string): Promise<Answered> =>
  await send(personPath(businessKey, RENEW_PATH), cookieHeaders(token), {});

/** `subject` mapped into bravo too, as a member there with a person and an actor of its own. */
async function alsoMemberOfBravo(subject: string): Promise<void> {
  await world.db.app.withBusiness(world.bravo, async (tx) => {
    const personId = await insertPerson(tx, 'Renewer Bravo');
    const actorId = await insertActor(tx, personId);
    await insertMembership(tx, personId);
    const loginId = await insertLogin(tx, subject);
    await insertMapping(tx, loginId, personId, actorId);
  });
}

it.skipIf(serverUrl === undefined)(
  'a renewal through a business the person is not in is refused as the door refuses it there, asks the provider nothing and ends nothing',
  async () => {
    const session = await adopted();
    const before = await rowOf(session.sessionId);
    const door = await servedIn('bravo', session.token);
    expect(door).not.toBe('ok');

    const refused = await renewAt('bravo', session.token);
    expect(refused.status).not.toBe(200);
    expect(refused.code).toBe(door);
    expect(refused.setCookies).toEqual([]);
    expect(asked).toHaveLength(0);
    expect(await rowOf(session.sessionId)).toEqual(before);
    expect(await ended(session.sessionId)).toBe(false);

    expect((await renewAt('alpha', session.token)).status).toBe(200);
  },
);

it.skipIf(serverUrl === undefined)(
  'one login in two businesses: once its access in alpha ends, a renewal through alpha is refused and one through bravo renews, its token served in bravo alone',
  async () => {
    const who = await memberOf();
    await alsoMemberOfBravo(who.subject);
    const session = await adopted({ subject: who.subject });
    expect(await servedIn('alpha', session.token)).toBe('ok');
    expect(await servedIn('bravo', session.token)).toBe('ok');

    const result = (await asOwner('access.end', { holderId: who.personId })) as {
      readonly refused?: boolean;
    };
    expect(result.refused, JSON.stringify(result)).not.toBe(true);

    const inAlpha = await renewAt('alpha', session.token);
    expect(inAlpha.code).toBe('AUTH_ACCESS_ENDED');
    expect(inAlpha.setCookies).toEqual([]);
    expect(asked).toHaveLength(0);
    expect(await ended(session.sessionId)).toBe(false);

    const inBravo = await renewAt('bravo', session.token);
    expect(inBravo.status, inBravo.text).toBe(200);
    const minted = renewedToken(inBravo) ?? '';
    expect(minted).not.toBe('');
    expect(asked).toHaveLength(1);
    expect(await servedIn('bravo', minted)).toBe('ok');
    expect(await servedIn('alpha', minted)).toBe('AUTH_ACCESS_ENDED');
  },
);
