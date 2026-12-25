// SPDX-License-Identifier: AGPL-3.0-only
//
// A step-up wins over a renewal that was already at the provider. The
// renewal asks the provider with the session's kept refresh token; while it
// waits, the person steps up (the factor verify commits) and, in the second
// case, the page trades the stepped-up token for the cookie. The provider's
// answer then lands: it is dropped. The cookie that asked is handed no token,
// the session keeps the step-up's refresh token, nothing ends and no replay
// is raised; the stepped-up token is traded, served and renews.
//
// The token the step-up's trade replaced is refused at the renewal, and a
// money action it carries is judged at its own assurance: refused
// `STEP_UP_REQUIRED`, writing nothing, while the stepped-up cookie's same
// action is applied. Steps are ordered by what the provider stand-in reports,
// never by a sleep.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { keepingRefresh } from '../../apps/api/auth/renewal-custody.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { FactorSession, ProviderAnswer } from '../../packages/core-commands/src/index.ts';
import { digestOf } from '../../packages/core-records/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import { pathOf } from '../../packages/core-wire/src/surface.ts';
import { enrolCaller } from '../acceptance/cast.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import { recordFactor, type Member } from '../commands/fixture.ts';
import { gate } from '../support/lock-waits.ts';
import { ended, rowOf } from './renewal-rows.ts';
import { presentedOf, upgrading } from './renewal-step-up.ts';
import {
  adopted,
  asked,
  cookieHeaders,
  provideWith,
  renew,
  renewal,
  renewedToken,
  rotateAtProvider,
  send,
  servedTo,
  signals,
  trade,
  useRenewalWorld,
  world,
  type Answered,
  type Session,
} from './renewal-world.ts';

useRenewalWorld('renewalstep');

const RENEWING = { renewable: true, businessKey: 'alpha' };

/** How many replayed-cookie signals the API raised since they were last cleared. */
const replays = (): number =>
  signals.filter((signal) => signal.kind === 'renewal-cookie-replayed').length;

/** Waits until `done` holds, looking every 10 ms, for at most 5 seconds. */
async function until(done: () => boolean, what: string): Promise<void> {
  for (let look = 0; look < 500; look += 1) {
    if (done()) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`never: ${what}`);
}

/** The provider held: its refresh waits for the gate, then rotates as GoTrue does. */
function heldProvider(): { readonly release: () => void; readonly minted: () => string } {
  const held = gate();
  let minted = '';
  provideWith(async (refreshToken): Promise<ProviderAnswer<FactorSession>> => {
    await held.promise;
    const answer = await rotateAtProvider(refreshToken);
    if (answer.ok) minted = answer.value.accessToken;
    return answer;
  });
  return { release: held.release, minted: () => minted };
}

/** The person steps up on `session`: the verify's access token and the refresh token it kept. */
async function steppedUp(session: Session): Promise<{ stepped: string; refresh: string }> {
  const signedInAt = Number((session.claims['amr'] as { timestamp: number }[])[0]?.timestamp);
  const provider = upgrading();
  const kept = keepingRefresh(provider, {
    database: world.db.app,
    businessId: world.alpha,
    presented: presentedOf(session.subject, session.sessionId, signedInAt),
    renewal,
    startsRenewal: false,
  });
  const verified = await kept.verify(session.token, 'factor-one', '123456');
  expect(verified.ok).toBe(true);
  return {
    stepped: verified.ok ? verified.value.accessToken : '',
    refresh: provider.issued[0] ?? '',
  };
}

/** A renewal of `session` held at the provider until `meanwhile` has committed. */
async function renewalLandingAfter<T>(
  session: Session,
  meanwhile: () => Promise<T>,
): Promise<{ readonly renewed: Answered; readonly minted: string; readonly done: T }> {
  const provider = heldProvider();
  const renewing = renew(session.token, { inputSecondsAgo: 0 });
  await until(() => asked.length === 1, 'the renewal reached the provider');
  const done = await meanwhile();
  provider.release();
  const renewed = await renewing;
  expect(provider.minted()).not.toBe('');
  expect(renewed.text).not.toContain(provider.minted());
  return { renewed, minted: provider.minted(), done };
}

/** The session as the step-up left it: its refresh token kept, `current` the cookie's token. */
async function keptAsTheStepUpLeftIt(session: Session, refresh: string, current: string) {
  const row = await rowOf(session.sessionId);
  expect(row?.refresh_token).toBe(refresh);
  expect(row?.current_digest).toBe(digestOf(current));
  expect(asked).toHaveLength(1);
  expect(replays()).toBe(0);
  expect(await ended(session.sessionId)).toBe(false);
}

describe.skipIf(serverUrl === undefined)('a renewal the provider answers after a step-up', () => {
  it('after the verify commits, the answer is dropped and the cookie is handed no token; the trade then adopts the step-up', async () => {
    const session = await adopted();
    const { renewed, done } = await renewalLandingAfter(session, () => steppedUp(session));
    expect(renewed.status, renewed.text).toBe(200);
    expect(renewedToken(renewed)).toBeUndefined();
    expect(renewed.text).not.toContain(done.stepped);
    await keptAsTheStepUpLeftIt(session, done.refresh, session.token);

    const traded = await trade(done.stepped, RENEWING);
    expect(traded.status, traded.text).toBe(200);
    expect(traded.body['renewable']).toBe(true);
    expect(await servedTo(done.stepped)).toBe('ok');
    expect((await renew(done.stepped)).status).toBe(200);
  });

  it('after the verify and its trade commit, the old cookie is refused and handed nothing; the step-up’s cookie renews', async () => {
    const session = await adopted();
    const { renewed, done } = await renewalLandingAfter(session, async () => {
      const up = await steppedUp(session);
      const traded = await trade(up.stepped, RENEWING);
      expect(traded.status, traded.text).toBe(200);
      return up;
    });
    expect(renewed.code, renewed.text).toBe('AUTH_SESSION_EXPIRED');
    expect(renewedToken(renewed)).toBeUndefined();
    expect(renewed.text).not.toContain(done.stepped);
    await keptAsTheStepUpLeftIt(session, done.refresh, done.stepped);

    expect(await servedTo(done.stepped)).toBe('ok');
    expect((await renew(done.stepped)).status).toBe(200);
  });
});

/** A client of alpha, made by its owner: the record a money action names. */
async function aClient(): Promise<string> {
  const name = `Made-up Client ${randomUUID().slice(0, 6)}`;
  await executeCommand(world.db.app, world.alpha as BusinessId, world.ada.presented, 'api', {
    command: 'client.create',
    operationId: randomUUID(),
    name,
  } as never);
  const [row] = await world.db.admin.execute<{ readonly id: string }>(
    'select id from public.clients where business_id = $1 and name = $2',
    [world.alpha, name],
  );
  expect(row, `the client ${name}`).toBeDefined();
  return row?.id ?? '';
}

/** A money action carried by the tab's renewable cookie: the client's Xero contact set. */
async function setXero(token: string, recordId: string): Promise<Answered> {
  return await send(personPath('alpha', pathOf('record.set_external_id')), cookieHeaders(token), {
    operationId: randomUUID(),
    recordId,
    sourceSystem: 'xero',
    sourceId: randomUUID(),
  });
}

const idsOf = async (recordId: string): Promise<readonly unknown[]> =>
  await world.db.admin.execute(
    'select source_id from public.record_external_ids where record_id = $1',
    [recordId],
  );

describe.skipIf(serverUrl === undefined)('the cookie a step-up replaced moves no money', () => {
  it('refused at the renewal, it is refused STEP_UP_REQUIRED on a money action and writes nothing; the step-up’s cookie is applied', async () => {
    const payer = await enrolCaller(world.db, world.alpha, 'alpha', 'payer', {
      membership: true,
      actions: ['manage'],
      collections: ['billing'],
    });
    const session = await adopted({ subject: payer.subject });
    const clientId = await aClient();
    const { stepped } = await steppedUp(session);
    expect((await trade(stepped, RENEWING)).status).toBe(200);
    expect((await renew(session.token)).code).toBe('AUTH_SESSION_EXPIRED');

    const refused = await setXero(session.token, clientId);
    expect([refused.status, refused.code], refused.text).toEqual([403, 'STEP_UP_REQUIRED']);
    expect(await idsOf(clientId)).toEqual([]);

    // The stand-in verifies at the provider alone, so the factor goes on record here,
    // as the verify route writes it. The replaced cookie is then stopped at the door.
    await world.db.app.withBusiness(
      world.alpha,
      async (tx) => await recordFactor(tx, payer as unknown as Member),
    );
    const atTheDoor = await setXero(session.token, clientId);
    expect(atTheDoor.code, atTheDoor.text).toBe('AUTH_SECOND_FACTOR_REQUIRED');
    expect(await idsOf(clientId)).toEqual([]);

    const applied = await setXero(stepped, clientId);
    expect(applied.code, applied.text).toBe('ok');
    expect(await idsOf(clientId)).toHaveLength(1);
  });
});
