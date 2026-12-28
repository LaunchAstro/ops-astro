// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Proves reference completion verifies actual custody-stored bytes even when the store returns no verified digest.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMediaStore, withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import { custodyObjectStore } from '../../packages/core-custody/src/media-custody.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, tia, useClientsWorld } from '../authority/c32-clients-world.ts';
import { openObjectWorld } from '../custody/object-store-fake.ts';
import { sendOwn } from './brand-voice-submit-racers.ts';
import { PASS_SCAN, PDF, referenceClient, rows, startBody } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

test.each([false, true])(
  'custody completion requires the scanned bytes to match the declaration, altered=%s',
  async (altered) => {
    const clientId = await referenceClient();
    const custody = await openObjectWorld();
    const { world } = harness;
    const store = custodyObjectStore(custody.custody, 'media_store', world.alpha);
    const command = (body: Readonly<Record<string, unknown>>) =>
      withMediaStore(store, () => sendOwn(world.db.appUrl, world.alpha, tia, body));
    try {
      const opened = await command({ command: 'reference.upload_start', ...startBody(clientId) });
      expect(opened).not.toHaveProperty('refused');
      if ('refused' in opened) throw new Error('Reference start refused');
      const referenceId = String(opened.detail['referenceId']);
      const parts = opened.detail['parts'] as readonly { url: string }[];
      expect(parts).toHaveLength(1);
      const part = parts[0];
      if (part === undefined) throw new Error('Missing reference upload URL');
      const bytes = PDF.slice();
      if (altered) bytes[bytes.length - 1] = 33;
      expect((await custody.sendSigned('PUT', part.url, bytes)).status).toBe(200);
      const completed = await withReferenceScanner(PASS_SCAN, () =>
        command({
          command: 'reference.upload_complete',
          operationId: randomUUID(),
          referenceId,
        }),
      );
      if (altered) {
        expect(completed).toMatchObject({ refused: true, code: 'REFERENCE_SCAN_FAILED' });
        expect(await rows(clientId)).toMatchObject([{ status: 'pending' }]);
        expect(custody.objects.size).toBe(0);
      } else {
        expect(completed).toMatchObject({ detail: { referenceId, status: 'ready' } });
        expect(await rows(clientId)).toMatchObject([{ status: 'ready' }]);
        expect([...custody.objects.values()]).toEqual([PDF]);
      }
    } finally {
      await custody.close();
    }
  },
);
