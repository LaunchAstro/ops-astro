// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A staged import completed through the ordinary upload command remains copied after removal, preventing retry failures and file resurrection.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, createClient, detailOf, useClientsWorld } from '../authority/c32-clients-world.ts';
import { file, prepare, upload, complete } from './client-references-import-world.ts';
import { PASS_SCAN } from './client-references-world.ts';

useClientsWorld();
describe.skipIf(serverUrl === undefined)('copy identity across upload completion paths', () => {
  it.each(['ready', 'removed'])(
    'keeps an ordinary completion copied after it is %s',
    async (state) => {
      const clientId = await createClient(`Other completion path ${state}`);
      const source = file(clientId);
      const started = await upload(source);
      const referenceId = started['referenceId'];
      const completed = await withReferenceScanner(PASS_SCAN, () =>
        as('/reference/upload_complete', { operationId: randomUUID(), referenceId }),
      );
      expect(completed.status).toBe(200);
      if (state === 'removed')
        expect(
          (await as('/reference/remove', { operationId: randomUUID(), referenceId })).status,
        ).toBe(200);
      const again = await prepare(clientId, [source], true);
      expect(again.status).toBe(200);
      expect(detailOf(again)['skipped']).toEqual([source.voiceReferenceId]);
      expect(detailOf(again)['uploads']).toEqual([]);
      expect(detailOf(again)['refused']).toEqual([]);
    },
  );
  it('skips a completed source when its later notes change while keeping its client fixed', async () => {
    const clientId = await createClient('Later source notes');
    const source = file(clientId);
    await upload(source);
    expect((await complete(clientId, [source.voiceReferenceId])).status).toBe(200);
    const again = await prepare(clientId, [{ ...source, likes: 'A later source note' }], true);
    expect(again.status).toBe(200);
    expect(detailOf(again)['skipped']).toEqual([source.voiceReferenceId]);
    expect(detailOf(again)['uploads']).toEqual([]);
    const otherClient = await createClient('Different source client');
    const remapped = await prepare(otherClient, [{ ...source, clientId: otherClient }], true);
    expect(detailOf(remapped)['refused']).toEqual([
      { voiceReferenceId: source.voiceReferenceId, code: 'SOURCE_MISMATCH' },
    ]);
  });
});
