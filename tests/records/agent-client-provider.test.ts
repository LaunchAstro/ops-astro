// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { LINE, answer, asAgent, clientPerson, said, voiceDelegation } from './brand-voice-world.ts';

useClientsWorld();

async function answeredClient(name: string) {
  const client = await freshClient(name);
  const person = await clientPerson(client.id);
  expect(
    outcome(
      await answer(client.id, LINE, said('Synthetic private answer'), { token: person.token }),
    ),
  ).toEqual({ status: 200, code: 'ok' });
  const delegation = await voiceDelegation(client.id, 'bounded_questionnaire_read');
  return { client, delegation };
}

describe.skipIf(serverUrl === undefined)('client content needs the acting agent provider', () => {
  it('a delegated questionnaire read returns no client content while AI permission is off', async () => {
    const { client, delegation } = await answeredClient('Provider Off');
    const read = await asAgent('/questionnaire/get', { clientId: client.id }, delegation);
    expect(read.code).toBe('CLIENT_MODEL_USE_OFF');
    expect(read.text).not.toContain('Synthetic private answer');
    expect(read.text).not.toContain('questionnaire');
    expect(read.text).not.toContain(client.id);
  });

  it('client permission alone supplies no provider to an unbound delegated agent', async () => {
    const { client, delegation } = await answeredClient('Provider Missing');
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await tx.query(
        `update public.clients set model_egress = true, model_providers = '{claude,chatgpt}'
          where business_id = $1 and id = $2`,
        [tx.businessId, client.id],
      );
    });
    const read = await asAgent('/questionnaire/get', { clientId: client.id }, delegation);
    expect(read.code).toBe('CLIENT_MODEL_USE_OFF');
    expect(read.text).not.toContain('Synthetic private answer');
    expect(read.text).not.toContain(client.id);
  });
});
