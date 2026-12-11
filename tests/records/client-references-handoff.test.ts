// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withSession } from '../../packages/core-records/src/index.ts';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import { serveQuestionnaireHandoff } from '../../packages/core-commands/src/reads/questionnaire-handoff.ts';
import type { HandoffReference } from '../../packages/core-wire/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { as, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { clientPerson } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import { PDF, referenceClient, scannedComplete, send, start } from './client-references-world.ts';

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
  const answer = await withMediaStore(MEDIA_STORE, () =>
    as('/questionnaire/handoff', { clientId: file.clientId }),
  );
  expect(answer.status).toBe(200);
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
      Promise.resolve([hostile]),
    ),
  );
  expect(answer).toHaveProperty('refused', true);
  expect(JSON.stringify(answer)).not.toContain('CROSS_CLIENT_CANARY');
  expect(JSON.stringify(answer)).not.toContain('CANARY-handoff');
});
