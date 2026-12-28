// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Xero contact id isolation (#2643): two businesses, two clients, one billing:manage grant each; every crossing (the other client, the other business by id, by path or by its ContactID) is refused, writes nothing, and no answer carries a foreign record id or ContactID.
/* eslint-disable max-lines-per-function -- one isolation proof, its crossings in order */
//
// #2643 named isolation test: two businesses, two clients, one grant each.
// Alpha's Tess holds `billing:manage` at alpha's first client only; bravo's
// Bo holds it at bravo's client only. Each sets its own client's Xero
// ContactID; every crossing (the other client of one's own business, the
// other business's client, by its id or by the ContactID it holds) is refused
// and writes nothing, and no answer, refusals included, carries a foreign
// record id or a foreign ContactID. Every name and id is made up.

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { enrol, grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { freshClient, getRecord } from './client-record-world.ts';
import {
  atClient,
  billingHolder,
  contactId,
  setXero,
  storedIds,
  xeroOf,
} from './xero-contact-id-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('Xero contact id isolation', () => {
  it('two businesses, two clients, one grant each: every crossing is refused, writes nothing and names nothing foreign', async () => {
    const { world } = harness;
    const alphaOne = await freshClient('Alpha One');
    const alphaTwo = await freshClient('Alpha Two');
    // Bravo's client, made by a bravo writer who holds no billing key.
    const maker = await enrol(world.db.app, world.bravo, 'bravo_maker');
    await world.db.app.withBusiness(world.bravo, async (tx) => {
      await grantTo(tx, maker, 'write', WHOLE_BUSINESS, false, 'record');
    });
    const bravoOne = await freshClient(
      'Bravo One',
      await tokenFor(maker.presented.subject),
      'bravo',
    );
    const tess = await billingHolder(world.alpha, 'tess', atClient(alphaOne.id));
    const bo = await billingHolder(world.bravo, 'bo', atClient(bravoOne.id));

    const alphaMarker = contactId();
    const bravoMarker = contactId();
    const planted = await setXero(alphaOne.id, alphaMarker, { token: tess.token });
    expect(outcome(planted)).toEqual({ status: 200, code: 'ok' });
    const theirs = await setXero(bravoOne.id, bravoMarker, { token: bo.token, key: 'bravo' });
    expect(outcome(theirs)).toEqual({ status: 200, code: 'ok' });

    const before = await storedIds();
    const crossings = [
      // Another client of the same business.
      ['tess at alpha two', await setXero(alphaTwo.id, contactId(), { token: tess.token })],
      ['tess clears alpha two', await setXero(alphaTwo.id, null, { token: tess.token })],
      // Another business's client, through one's own business.
      ['tess at bravo one', await setXero(bravoOne.id, contactId(), { token: tess.token })],
      ['bo at alpha one', await setXero(alphaOne.id, null, { token: bo.token, key: 'bravo' })],
      // Another business's ContactID onto one's own other client: allowed only where
      // the grant reaches, and never a probe of whether bravo holds it.
      [
        'tess sets bravo marker on alpha two',
        await setXero(alphaTwo.id, bravoMarker, { token: tess.token }),
      ],
      // Another business named on the path itself.
      [
        'tess on the bravo path',
        await setXero(alphaOne.id, null, { token: tess.token, key: 'bravo' }),
      ],
      ['bo on the alpha path', await setXero(bravoOne.id, null, { token: bo.token, key: 'alpha' })],
    ] as const;
    for (const [why, answer] of crossings) {
      expect(outcome(answer).status, why).toBeGreaterThanOrEqual(400);
      expect(outcome(answer).status, why).toBeLessThan(500);
      for (const foreign of [bravoOne.id, bravoMarker, alphaMarker]) {
        expect(answer.text.toLowerCase(), `${why} names ${foreign}`).not.toContain(foreign);
      }
    }
    expect(await storedIds()).toEqual(before);

    // Each reads its own, and the other business's record is not there.
    expect((await xeroOf(alphaOne.id, tess.token)).map((id) => id.sourceId)).toEqual([alphaMarker]);
    expect((await xeroOf(bravoOne.id, bo.token, 'bravo')).map((id) => id.sourceId)).toEqual([
      bravoMarker,
    ]);
    const across = await getRecord(bravoOne.id, tess.token);
    expect(outcome(across).status).toBe(404);
    expect(across.text.toLowerCase()).not.toContain(bravoMarker);
    const acrossBack = await getRecord(alphaOne.id, bo.token, 'bravo');
    expect(outcome(acrossBack).status).toBe(404);
    expect(acrossBack.text.toLowerCase()).not.toContain(alphaMarker);
  });
});
