// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a lead came from, on the board (#3344): an enquiry's source under the name people read and
// the campaign of the first enquiry that named one, which a later enquiry doesn't change; and
// neither reaches somebody whose grants stop short of that client.

import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  createClient,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantTo } from '../commands/fixture.ts';
import {
  bodyOf,
  enquiry,
  filed,
  mountIntake,
  post,
  RECORDED,
  type Sent,
} from './enquiry-intake-world.ts';

useClientsWorld();
beforeAll(async () => {
  if (serverUrl !== undefined) await mountIntake();
});

const named = (utmCampaign: string): Sent => ({
  attribution: { ...(enquiry()['attribution'] as Sent), utmCampaign },
});

const boardRow = async (clientId: unknown) => {
  const answer = await as('/client/board', {});
  expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
  return (answer.body['clients'] as readonly Sent[]).find((row) => row['clientId'] === clientId);
};

describe.skipIf(serverUrl === undefined)('where a lead came from, on the board', () => {
  it('is the enquiry’s source by name and the first campaign named, whatever comes later', async () => {
    const first = enquiry({ source: 'organic-search', ...named(' ') });
    expect(await post(bodyOf(first))).toEqual(RECORDED);
    const clientId = (await filed(first['email']))[0]?.client_id;
    expect(await boardRow(clientId)).toMatchObject({ source: 'Google search', campaign: null });
    for (const campaign of ['autumn-ads', 'winter-ads']) {
      const next = enquiry({ email: first['email'], source: 'meta-ads', ...named(campaign) });
      // oxlint-disable-next-line no-await-in-loop -- one after another, the order is the case
      expect(await post(bodyOf(next))).toEqual(RECORDED);
    }
    expect(await boardRow(clientId)).toMatchObject({
      source: 'Google search',
      campaign: 'autumn-ads',
    });
  });

  it('is nothing for a client with neither', async () => {
    const clientId = await createClient('No Source Made Up');
    expect(await boardRow(clientId)).toMatchObject({ source: null, campaign: null });
  });

  it('stays from one whose grants reach another client alone', async () => {
    const data = enquiry(named('hidden-campaign'));
    expect(await post(bodyOf(data))).toEqual(RECORDED);
    const mine = await createClient('Reached Made Up');
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await grantTo(tx, tia, 'read', { kind: 'party', id: mine }, false, 'record');
    });
    const whole = await as('/client/board', {});
    expect(whole.text).toContain('hidden-campaign');
    const answer = await as('/client/board', {}, tiaToken);
    expect(answer.body['clients']).toEqual([expect.objectContaining({ clientId: mine })]);
    expect(answer.text).not.toContain('hidden-campaign');
  });
});
