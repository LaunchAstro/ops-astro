// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { withSession } from '../../packages/core-records/src/index.ts';
import { serveQuestionnaireHandoff } from '../../packages/core-commands/src/reads/questionnaire-handoff.ts';
import type { HandoffReference } from '../../packages/core-wire/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, harness, tia, tiaToken, useClientsWorld } from '../authority/c32-clients-world.ts';
import { clientPerson, grantAtClient } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import { getRecord } from './client-record-world.ts';
import {
  PDF,
  complete,
  referenceClient,
  scannedComplete,
  send,
  start,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);
async function submittedFile() {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  expect((await scannedComplete(upload.referenceId)).status).toBe(200);
  const person = await clientPerson(clientId);
  await fill(clientId, READY_AT, person.actorId, 'CANARY-handoff');
  expect((await submit(clientId, { token: person.token })).status).toBe(200);
  return { clientId, referenceId: upload.referenceId };
}

test('a submitted handoff carries only its own ready files with short-lived attachment URLs', async () => {
  const file = await submittedFile();
  const answer = await as('/questionnaire/handoff', { clientId: file.clientId });
  expect(answer.status).toBe(200);
  expect(answer.body).toHaveProperty('handoff.leftOut', []);
  const handoff = answer.body['handoff'] as {
    submission: Record<string, unknown>;
    references: readonly HandoffReference[];
  };
  expect(Object.keys(handoff.submission).toSorted()).toEqual([
    'answers',
    'submissionId',
    'submittedAt',
    'submittedBy',
    'version',
  ]);
  expect(handoff.references).toHaveLength(1);
  const reference = handoff.references[0];
  expect(reference).toMatchObject({
    clientId: file.clientId,
    referenceId: file.referenceId,
    status: 'ready',
  });
  if (reference === undefined) throw new Error('Missing handoff reference');
  expect(new URL(reference.download.url).searchParams.get('response-content-disposition')).toBe(
    'attachment',
  );
  expect(new URL(reference.download.url).searchParams.get('X-Amz-Expires')).toBe('60');
  expect(MEDIA_STORE.send('GET', reference.download.url, new Uint8Array())).toEqual({
    status: 200,
    body: PDF,
  });
  expect(answer.text).not.toContain('object_key');
});

test('the handoff counts the files still being checked, and names none of them', async () => {
  const file = await submittedFile();
  const handOver = () => as('/questionnaire/handoff', { clientId: file.clientId });
  expect((await handOver()).body).toHaveProperty('handoff.beingChecked', 0);
  // One more file, uploaded whole by somebody else and waiting for its check.
  const waiting = await start(file.clientId);
  send(waiting.detail);
  expect((await complete(waiting.referenceId)).status).toBe(200);
  const answer = await handOver();
  expect(answer.body).toMatchObject({
    handoff: { references: [{ referenceId: file.referenceId }], leftOut: [], beingChecked: 1 },
  });
  expect(answer.text).not.toContain(waiting.referenceId);
  // A changed file put back to be checked again is counted too, and no longer named.
  await harness.world.db.admin.execute(`select ops.reopen_file_scan($1, $2, 'put back')`, [
    harness.world.alpha,
    file.referenceId,
  ]);
  const again = await handOver();
  expect(again.body).toMatchObject({ handoff: { references: [], leftOut: [], beingChecked: 2 } });
  expect(again.text).not.toContain(file.referenceId);
});

test('the handoff refuses a reader that returns a file from another client', async () => {
  const file = await submittedFile();
  const hostile: HandoffReference = {
    referenceId: randomUUID(),
    clientId: randomUUID(),
    originalName: 'CROSS_CLIENT_CANARY',
    type: 'application/pdf',
    byteCount: 3,
    digest: 'sha256:' + 'a'.repeat(64),
    status: 'ready',
    kind: 'writing',
    direction: 'keep',
    currentFit: 'current',
    likes: '',
    dislikes: '',
    desiredChanges: '',
    download: {
      referenceId: randomUUID(),
      url: 'https://example.invalid/private',
      method: 'GET',
      expiresAt: new Date().toISOString(),
    },
  };
  const { world } = harness;
  const answer = await withSession(world.db.app, world.alpha, world.ada.presented, (tx, session) =>
    serveQuestionnaireHandoff(tx, session, { clientId: file.clientId, form: 'brand_voice' }, () =>
      Promise.resolve({ references: [hostile], leftOut: [], beingChecked: 0 }),
    ),
  );
  expect(answer).toHaveProperty('refused', true);
  expect(JSON.stringify(answer)).not.toContain('CROSS_CLIENT_CANARY');
  expect(JSON.stringify(answer)).not.toContain('CANARY-handoff');
});

// Red with the hidden file's answer given to a hand-over too: NOT_FOUND, and no hand-over at all.
test('a file sent back to the scanner while the handoff signs is left out by name, and the rest go', async () => {
  const file = await submittedFile();
  const second = await start(file.clientId);
  send(second.detail);
  expect((await scannedComplete(second.referenceId)).status).toBe(200);
  const original = MEDIA_STORE.signRead.bind(MEDIA_STORE);
  const signing = vi.spyOn(MEDIA_STORE, 'signRead').mockImplementationOnce(async (...call) => {
    await harness.world.db.admin.execute(
      `select ops.reopen_file_scan($1, $2, 'put back from a copy')`,
      [harness.world.alpha, second.referenceId],
    );
    return await original(...call);
  });
  let answer: Awaited<ReturnType<typeof as>>;
  try {
    answer = await as('/questionnaire/handoff', { clientId: file.clientId });
  } finally {
    signing.mockRestore();
  }
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({
    handoff: {
      references: [{ referenceId: file.referenceId }],
      leftOut: [{ referenceId: second.referenceId, code: 'REFERENCE_NOT_READY' }],
    },
  });
});

/** An unsettled removal: listed for the uploader and the owner, withheld everywhere else. */
async function expectWithheldWhileRemoving(
  file: Awaited<ReturnType<typeof submittedFile>>,
): Promise<void> {
  expect((await as('/reference/list', { clientId: file.clientId }, tiaToken)).body).toMatchObject({
    references: [{ referenceId: file.referenceId, status: 'removing' }],
  });
  // The owner, who may remove it, still finds it to retry; nobody can read its bytes.
  expect((await as('/reference/list', { clientId: file.clientId })).body).toMatchObject({
    references: [{ referenceId: file.referenceId, status: 'removing' }],
  });
  expect((await getRecord(file.clientId)).body).toHaveProperty('referenceCount', 0);
  expect((await as('/reference/sign_read', { referenceId: file.referenceId })).code).toBe(
    'REFERENCE_NOT_READY',
  );
  const handoff = await as('/questionnaire/handoff', { clientId: file.clientId });
  expect(handoff.status).toBe(200);
  expect(handoff.body).toHaveProperty('handoff.references', []);
  expect((await scannedComplete(file.referenceId)).code).toBe('UPLOAD_NOT_OPEN');
}

test.each(['lost', 'late'] as const)(
  'a deleted object with a %s acknowledgement is withheld until removal is retried',
  async (acknowledgement) => {
    const file = await submittedFile();
    await grantAtClient(tia, file.clientId, 'questionnaire', 'read');
    const signed = await as('/reference/sign_read', { referenceId: file.referenceId });
    expect(signed.status).toBe(200);
    const original = MEDIA_STORE.remove.bind(MEDIA_STORE);
    const clock = vi.spyOn(Date, 'now');
    const erase = vi
      .spyOn(MEDIA_STORE, 'remove')
      .mockImplementationOnce(async (key: string, deadline?: number) => {
        expect(await original(key)).toBe(true);
        if (acknowledgement === 'lost') throw new Error('PRIVATE_DELETE_CANARY');
        if (deadline === undefined) throw new Error('Expected the command deadline');
        clock.mockReturnValue(deadline + 1);
        return true;
      });
    try {
      const removed = await as('/reference/remove', {
        operationId: randomUUID(),
        referenceId: file.referenceId,
      });
      expect(removed.code).toBe('STORE_REFUSED');
      expect(removed.text).not.toContain('PRIVATE_DELETE_CANARY');
      expect(MEDIA_STORE.send('GET', String(signed.body['url']), new Uint8Array()).status).toBe(
        404,
      );
    } finally {
      erase.mockRestore();
      clock.mockRestore();
    }
    await expectWithheldWhileRemoving(file);
    expect(
      (
        await as('/reference/remove', {
          operationId: randomUUID(),
          referenceId: file.referenceId,
        })
      ).status,
    ).toBe(200);
    expect((await as('/reference/list', { clientId: file.clientId }, tiaToken)).body).toMatchObject(
      {
        references: [],
      },
    );
  },
);
