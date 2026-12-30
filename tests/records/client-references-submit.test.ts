// SPDX-License-Identifier: AGPL-3.0-only
//
// No reference file holds up a questionnaire (#4004): a submission holds the client's answers, not
// the files. Unfinished, being checked, refused or being removed, the client's own or another
// person's, each leaves the submission as it would be without it.
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { fill, READY_AT, submit } from './brand-voice-submit-world.ts';
import { complete, referenceClient, rows, scan, send, start } from './client-references-world.ts';
import { meetRequired, webSubmit } from './website-onboarding-world.ts';

useClientsWorld();

/** One file in each state that is not ready: unfinished, waiting, refused and going. */
async function oneOfEach(clientId: string): Promise<void> {
  await start(clientId);
  for (const verdict of ['waiting', 'virus', 'removing'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one file after another
    const upload = await start(clientId);
    send(upload.detail);
    // oxlint-disable-next-line no-await-in-loop -- one file after another
    expect((await complete(upload.referenceId)).code).toBe('ok');
    // oxlint-disable-next-line no-await-in-loop -- one file after another
    if (verdict === 'virus') await scan(upload.referenceId, 'virus');
    if (verdict === 'removing')
      // oxlint-disable-next-line no-await-in-loop -- one file after another
      await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
        tx.query(
          `update public.client_references set status = 'removing' where business_id = $1 and id = $2`,
          [tx.businessId, upload.referenceId],
        ),
      );
  }
  const states = (await rows(clientId)).map((row) => row.status).toSorted();
  expect(states).toEqual(['pending', 'refused', 'removing', 'waiting']);
}

describe.skipIf(serverUrl === undefined)('a questionnaire beside files that are not ready', () => {
  it('is submitted by the client who uploaded them', async () => {
    const clientId = await referenceClient();
    await fill(clientId, READY_AT, tia.actorId, 'Made up');
    await oneOfEach(clientId);
    expect((await submit(clientId, { token: tiaToken })).code).toBe('ok');
  });

  it('is submitted by somebody else, who learns nothing of them', async () => {
    const clientId = await referenceClient();
    await fill(clientId, READY_AT, tia.actorId, 'Made up');
    await oneOfEach(clientId);
    const answer = await submit(clientId);
    expect(answer.code).toBe('ok');
    for (const { referenceId } of await rows(clientId))
      expect(answer.text).not.toContain(referenceId);
  });

  it('is submitted for the website form too', async () => {
    const clientId = await referenceClient();
    await meetRequired(clientId, { token: tiaToken });
    await oneOfEach(clientId);
    expect((await webSubmit(clientId, { token: tiaToken })).code).toBe('ok');
  });
});
