// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { ReferenceSummary } from '../../packages/core-records/src/voice/reference-types.ts';
import type { Answer } from '../acceptance/world.ts';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';
import { readOwnedReferences } from '../../packages/core-records/src/voice/references.ts';
import { as, detailOf, harness, outcome, tia, tiaToken } from '../authority/c32-clients-world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { scanReference } from '../acceptance/reference-bodies.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { freshClient } from './client-record-world.ts';

export const PDF: Uint8Array = new TextEncoder().encode('%PDF-1.7\nA made-up reference\n%%EOF');

export async function referenceClient(): Promise<string> {
  const client = await freshClient('References');
  await grantAtClient(tia, client.id, 'questionnaire', 'write');
  return client.id;
}

type StartBody = {
  readonly operationId: string;
  readonly clientId: string;
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly digest: string;
};
export const startBody = (clientId: string, bytes: Uint8Array = PDF): StartBody => ({
  operationId: randomUUID(),
  clientId,
  originalName: 'CANARY-private-reference.pdf',
  type: 'application/pdf',
  byteCount: bytes.length,
  digest: storedDigestOf(bytes),
});

export async function start(
  clientId: string,
  bytes: Uint8Array = PDF,
): Promise<{
  readonly body: StartBody;
  readonly detail: Record<string, unknown>;
  readonly referenceId: string;
}> {
  const body = startBody(clientId, bytes);
  const answer = await as('/reference/upload_start', body, tiaToken);
  expect(outcome(answer)).toEqual({ status: 200, code: 'ok' });
  return { body, detail: detailOf(answer), referenceId: String(detailOf(answer)['referenceId']) };
}

export function send(detail: Record<string, unknown>, bytes: Uint8Array = PDF): void {
  const parts = detail['parts'] as readonly { partNumber: number; url: string }[];
  for (const part of parts) {
    const from = (part.partNumber - 1) * MEDIA_STORE.partBytes;
    expect(
      MEDIA_STORE.send('PUT', part.url, bytes.subarray(from, from + MEDIA_STORE.partBytes)).status,
    ).toBe(200);
  }
}

export const complete = (referenceId: string, token: string = tiaToken): Promise<Answer> =>
  as('/reference/upload_complete', { operationId: randomUUID(), referenceId }, token);
/** The scanner's verdict on a waiting reference of either business. */
export const scan = async (
  referenceId: string,
  verdict: Parameters<typeof scanReference>[2] = 'clean',
): Promise<void> => await scanReference(harness.world.db.admin, referenceId, verdict);
/** The finish, and where it left the file waiting, the scanner's clean verdict: the finish's answer. */
export async function scannedComplete(referenceId: string, token?: string): Promise<Answer> {
  const answer = await complete(referenceId, token);
  if (detailOf(answer)['status'] === 'waiting') await scan(referenceId);
  return answer;
}
export const annotate = (
  referenceId: string,
  field: string,
  value: unknown,
  token: string = tiaToken,
): Promise<Answer> =>
  as('/reference/annotate', { operationId: randomUUID(), referenceId, field, value }, token);
export const rows = (
  clientId: string,
  personId: string = tia.personId,
): Promise<readonly ReferenceSummary[]> =>
  harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
    readOwnedReferences(tx, clientId, personId),
  );
