// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Starts a private reference upload using a granted person and identifier-only signed part URLs.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  detailOf,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { freshClient } from './client-record-world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('private client reference uploads', () => {
  it('a client starts a private PDF upload and receives only identifier-based part URLs', async () => {
    const client = await freshClient('Reference Upload');
    await grantAtClient(tia, client.id, 'questionnaire', 'write');
    const store = MEDIA_STORE;
    const bytes = new TextEncoder().encode('%PDF-1.7\nMade-up reference\n%%EOF');
    const marker = 'CANARY-reference-original-name.pdf';
    const started = await as(
      '/reference/upload_start',
      {
        operationId: randomUUID(),
        clientId: client.id,
        originalName: marker,
        type: 'application/pdf',
        byteCount: bytes.length,
        digest: storedDigestOf(bytes),
      },
      tiaToken,
    );
    expect(outcome(started)).toEqual({ status: 200, code: 'ok' });
    const detail = detailOf(started);
    expect(detail).toMatchObject({ status: 'pending', partBytes: 64 });
    expect(detail['parts']).toHaveLength(1);
    expect(started.text).not.toContain(marker);
    expect(store.objects.size).toBe(0);
  });
});
