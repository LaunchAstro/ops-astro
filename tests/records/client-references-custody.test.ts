// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withReferenceStore } from '../../packages/core-commands/src/index.ts';
import { custodyObjectStore } from '../../packages/core-custody/src/media-custody.ts';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, tia, useClientsWorld } from '../authority/c32-clients-world.ts';
import { openObjectWorld } from '../custody/object-store-fake.ts';
import { claimScan, SEEN_TAG } from '../support/file-scans.ts';
import { sendOwn } from './brand-voice-submit-racers.ts';
import { PDF, referenceClient, rows, startBody } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

// The store's own signature holds a part's length, never its bytes: what the bytes hash to is the
// scanner's question. So a file altered on its way is finished, and is never anyone's to read.
test.each([false, true])(
  'custody completion leaves the file to be checked, and altered bytes are refused there, altered=%s',
  // eslint-disable-next-line max-lines-per-function -- one file's way from its link to its verdict
  async (altered) => {
    const clientId = await referenceClient();
    const custody = await openObjectWorld();
    const { world } = harness;
    const store = custodyObjectStore(custody.custody, 'media_store', world.alpha);
    const command = (body: Readonly<Record<string, unknown>>) =>
      withReferenceStore(store, () => sendOwn(world.db.appUrl, world.alpha, tia, body));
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
      const completed = await command({
        command: 'reference.upload_complete',
        operationId: randomUUID(),
        referenceId,
      });
      expect(completed).toMatchObject({ detail: { referenceId, status: 'waiting' } });
      expect(await rows(clientId)).toMatchObject([{ status: 'waiting' }]);
      expect([...custody.objects.values()]).toEqual([bytes]);
      const claimed = await claimScan(world.db.admin, world.alpha, referenceId);
      expect(claimed.digest).toBe(storedDigestOf(PDF));
      const land = async (verdict: string, reason: string | null): Promise<unknown> => {
        const [answer] = await world.db.admin.execute<{ landed: unknown }>(
          `select ops.land_file_scan($1, $2, $3, $4, $5, $6, $7, $8, 'test', clock_timestamp())
             as landed`,
          [
            world.alpha,
            claimed.scan,
            claimed.claim,
            verdict,
            reason,
            bytes.length,
            storedDigestOf(bytes),
            SEEN_TAG,
          ],
        );
        return answer?.landed;
      };
      // Even a scanner that calls the altered bytes clean cannot open them.
      expect(await land('clean', null)).toBe(!altered);
      if (altered) expect(await land('refused', 'mismatch')).toBe(true);
      expect(await rows(clientId)).toMatchObject([
        altered ? { status: 'refused', refusal: 'mismatch' } : { status: 'ready' },
      ]);
    } finally {
      await custody.close();
    }
  },
);
