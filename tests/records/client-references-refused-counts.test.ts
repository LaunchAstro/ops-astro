// SPDX-License-Identifier: AGPL-3.0-only
//
// A file the check refused (#4004) goes on counting against the upload limits (#3187), as it did
// take a start, and so after it is removed: a refusal gives nobody a free try. The limits
// themselves are `client-references-limits`.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createQuotaGate,
  QUOTAS,
  withQuotaScope,
  type MediaUploadLimits,
} from '../../packages/core-records/src/identity/quota.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { clientPerson } from './brand-voice-world.ts';
import {
  complete,
  referenceClient,
  rows,
  scan,
  send,
  startBody,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

/** A start by the holder of `token`, who may have made `person` of them this hour. */
async function startWith(person: number, clientId: string, token: string) {
  const mediaUploads = { ...(QUOTAS.mediaUploads as MediaUploadLimits), person };
  const gate = createQuotaGate({ limits: { ...QUOTAS, mediaUploads } });
  return await withQuotaScope(gate, () =>
    as('/reference/upload_start', startBody(clientId), token),
  );
}

test('a file the check refused still counts, and goes on counting once it is removed', async () => {
  const clientId = await referenceClient();
  const who = await clientPerson(clientId);
  const started = await startWith(1, clientId, who.token);
  expect(started.code).toBe('ok');
  const detail = started.body['detail'] as Record<string, unknown>;
  const referenceId = String(detail['referenceId']);
  send(detail);
  expect((await complete(referenceId, who.token)).code).toBe('ok');
  await scan(referenceId, 'virus');
  const over = { code: 'QUOTA_EXCEEDED', names: ['mediaUploads', 'person'] };
  expect((await startWith(1, clientId, who.token)).body).toMatchObject(over);
  const removal = { operationId: randomUUID(), referenceId };
  expect((await as('/reference/remove', removal, harness.world.ada.token)).code).toBe('ok');
  expect(await rows(clientId, who.personId)).toEqual([]);
  expect((await startWith(1, clientId, who.token)).body).toMatchObject(over);
  expect((await startWith(2, clientId, who.token)).code).toBe('ok');
});
