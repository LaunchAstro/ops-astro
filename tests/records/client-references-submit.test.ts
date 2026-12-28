// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Pending references block submission with only the submitter’s own identifier disclosed; ready or removed references permit submission.
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { fill, READY_AT, submit } from './brand-voice-submit-world.ts';
import { referenceClient, scannedComplete, send, start } from './client-references-world.ts';
import { meetRequired, webSubmit } from './website-onboarding-world.ts';

useClientsWorld();
it.skipIf(serverUrl === undefined)(
  'a pending brand voice reference does not block website onboarding submission',
  async () => {
    const clientId = await referenceClient();
    await meetRequired(clientId, { token: tiaToken });
    await start(clientId);
    expect((await webSubmit(clientId, { token: tiaToken })).code).toBe('ok');
  },
);

describe.skipIf(serverUrl === undefined)('pending references block brand voice submission', () => {
  it('names the submitter’s pending reference and permits submission once the scan passes', async () => {
    const clientId = await referenceClient();
    await fill(clientId, READY_AT, tia.actorId, 'Made up');
    const upload = await start(clientId);
    const refused = await submit(clientId, { token: tiaToken });
    expect(refused.code).toBe('REFERENCES_PENDING');
    expect(refused.body['names']).toEqual([upload.referenceId]);
    send(upload.detail);
    expect((await scannedComplete(upload.referenceId)).code).toBe('ok');
    expect((await submit(clientId, { token: tiaToken })).code).toBe('ok');
  });

  it('keeps another uploader’s identity private while blocking, and permits submission after removal', async () => {
    const clientId = await referenceClient();
    await fill(clientId, READY_AT, tia.actorId, 'Made up');
    const upload = await start(clientId);
    const refused = await submit(clientId);
    expect(refused.code).toBe('REFERENCES_PENDING');
    expect(refused.body['names']).toEqual([]);
    expect(refused.text).not.toContain(upload.referenceId);
    await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
      tx.query('delete from public.client_references where business_id = $1 and id = $2', [
        tx.businessId,
        upload.referenceId,
      ]),
    );
    expect((await submit(clientId, { token: tiaToken })).code).toBe('ok');
  });
});
