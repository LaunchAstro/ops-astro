// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function, no-await-in-loop -- compare each import transaction with its durable state */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  createClient,
  detailOf,
  harness,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import {
  complete,
  file,
  prepare,
  scanCopies,
  snapshot,
  upload,
} from './client-references-import-world.ts';
import { PDF, send } from './client-references-world.ts';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';
useClientsWorld();

describe.skipIf(serverUrl === undefined)('client-references import isolation', () => {
  it('copies five scanned files over two clients with all six notes and skips a second apply', async () => {
    const clients = [await createClient('Import one'), await createClient('Import two')];
    const files = Array.from({ length: 5 }, (_, at) => file(clients[at % 2]!));
    for (const one of files) await upload(one);
    for (const clientId of clients) {
      const group = files.filter((one) => one.clientId === clientId);
      const ids = group.map((one) => one.voiceReferenceId);
      const done = await complete(clientId, ids);
      expect(done.code).toBe('ok');
      // Whole is not copied: the files are named apart until each has passed its check.
      expect(detailOf(done)).toMatchObject({ copied: [], waiting: ids });
      const asked = await prepare(clientId, group, true);
      expect(detailOf(asked)).toMatchObject({ waiting: ids, skipped: [], uploads: [] });
      await scanCopies(ids);
      const rows = await harness.world.db.admin.execute<{
        declared_digest: string;
        likes: string;
        dislikes: string;
        desired_changes: string;
        kind: string;
        direction: string;
        current_fit: string;
        copied_at: Date;
        source_uploaded_at: Date;
        voice_source_id: string;
        status: string;
      }>(
        'select r.*, c.voice_source_id, c.copied_at, c.source_uploaded_at from public.client_references r join public.client_reference_copies c on c.business_id=r.business_id and c.reference_id=r.id where r.business_id = $1 and r.client_id = $2 order by c.voice_source_id',
        [harness.world.alpha, clientId],
      );
      expect(rows).toHaveLength(group.length);
      const listed = await as('/reference/list', { clientId });
      expect(listed.status).toBe(200);
      expect(listed.body).toMatchObject({
        references: group.map((one) =>
          expect.objectContaining({
            digest: one.digest,
            likes: one.likes,
            copiedFromVoice: expect.objectContaining({
              voiceReferenceId: one.voiceReferenceId,
              uploadedAt: '2026-01-01T00:00:00.000Z',
            }),
          }),
        ),
      });
      for (const row of rows)
        expect(row).toMatchObject({
          declared_digest: storedDigestOf(PDF),
          likes: 'CANARY-import-likes',
          dislikes: 'CANARY-import-dislikes',
          desired_changes: 'CANARY-import-changes',
          kind: 'writing',
          direction: 'partly',
          current_fit: 'dated',
          status: 'ready',
        });
      expect(
        rows.every(
          (row) =>
            row.copied_at instanceof Date &&
            row.source_uploaded_at.toISOString() === '2026-01-01T00:00:00.000Z',
        ),
      ).toBe(true);
      const again = await prepare(clientId, group, true);
      expect(again.code).toBe('ok');
      expect(detailOf(again)['uploads']).toEqual([]);
      expect(detailOf(again)['skipped']).toEqual(group.map((one) => one.voiceReferenceId));
    }
  });

  it('dry run leaves every public and ops table and all store state unchanged', async () => {
    const clientId = await createClient('Dry import');
    const one = file(clientId);
    const before = await snapshot();
    const storeBefore = MEDIA_STORE.calls.length;
    const objectsBefore = [...MEDIA_STORE.objects.keys()];
    const result = await prepare(clientId, [one]);
    expect(result.status).toBe(200);
    expect(result.code).toBe('ok');
    expect(detailOf(result)['planned']).toEqual([one.voiceReferenceId]);
    expect(await snapshot()).toEqual(before);
    expect(MEDIA_STORE.calls.length).toBe(storeBefore);
    expect([...MEDIA_STORE.objects.keys()]).toEqual(objectsBefore);
  });

  it('refuses a foreign, unknown or archived client as a whole call and keeps another client usable', async () => {
    const foreign = await createClient('Foreign import', harness.world.bea.token, 'bravo');
    const archived = await createClient('Archived import');
    expect(
      (await as('/client/archive', { operationId: randomUUID(), clientId: archived })).code,
    ).toBe('ok');
    for (const clientId of [foreign, randomUUID(), archived]) {
      const one = file(clientId);
      const storeBefore = MEDIA_STORE.calls.length;
      const result = await prepare(clientId, [one], true);
      expect(result.status).not.toBe(200);
      expect(result.code).toBe(clientId === archived ? 'CLIENT_ARCHIVED' : 'NOT_FOUND');
      expect(result.text).not.toContain(one.voiceReferenceId);
      expect(MEDIA_STORE.calls.length).toBe(storeBefore);
    }
    const good = file(await createClient('Allowed import'));
    await upload(good);
    expect((await complete(good.clientId, [good.voiceReferenceId])).code).toBe('ok');
  });

  it('refuses agents and teammates without business-wide manage before any storage call', async () => {
    const clientId = await createClient('Managed import');
    const one = file(clientId);
    const before = MEDIA_STORE.calls.length;
    expect((await prepare(clientId, [one], true, tiaToken)).status).toBe(403);
    const agent = await call(
      harness.world.api,
      agentPath('alpha', '/reference/import'),
      { operationId: randomUUID(), phase: 'prepare', clientId, files: [one], apply: true },
      bearer(harness.world.agent.token),
    );
    expect(agent.status).toBe(403);
    expect(MEDIA_STORE.calls.length).toBe(before);
  });

  it('resumes interrupted staging, refuses a changed source mapping and serialises duplicate imports', async () => {
    const clientId = await createClient('Resume import');
    const one = file(clientId);
    const staged = await Promise.all([
      prepare(clientId, [one], true),
      prepare(clientId, [one], true),
    ]);
    expect(staged.map((answer) => answer.code)).toEqual(['ok', 'ok']);
    const uploads = staged.map(
      (answer) => (detailOf(answer)['uploads'] as Record<string, unknown>[])[0]!,
    );
    expect(uploads[0]!['referenceId']).toBe(uploads[1]!['referenceId']);
    const otherId = await createClient('Remapped import');
    const remapped = await prepare(otherId, [{ ...one, clientId: otherId }], true);
    expect(detailOf(remapped)['refused']).toEqual([
      { voiceReferenceId: one.voiceReferenceId, code: 'SOURCE_MISMATCH' },
    ]);
    const changed = await prepare(clientId, [{ ...one, digest: `sha256:${'0'.repeat(64)}` }], true);
    expect(detailOf(changed)['refused']).toEqual([
      { voiceReferenceId: one.voiceReferenceId, code: 'SOURCE_MISMATCH' },
    ]);
    send(uploads[0]!, PDF);
    const done = await Promise.all([
      complete(clientId, [one.voiceReferenceId]),
      complete(clientId, [one.voiceReferenceId]),
    ]);
    expect(done.map((answer) => answer.code)).toEqual(['ok', 'ok']);
    // The second finds it whole already, and says the same.
    for (const answer of done)
      expect(detailOf(answer)).toMatchObject({ copied: [], waiting: [one.voiceReferenceId] });
    await scanCopies([one.voiceReferenceId]);
    expect(detailOf(await complete(clientId, [one.voiceReferenceId]))).toMatchObject({
      copied: [],
      waiting: [],
      skipped: [one.voiceReferenceId],
    });
  });

  it('names a file its check refused by the reason, and copies it anew once it was removed', async () => {
    const clientId = await createClient('Refused import');
    const one = file(clientId);
    const started = await upload(one);
    await complete(clientId, [one.voiceReferenceId]);
    await scanCopies([one.voiceReferenceId], 'virus');
    const refused = [{ voiceReferenceId: one.voiceReferenceId, code: 'FILE_VIRUS' }];
    const before = MEDIA_STORE.calls.length;
    expect(detailOf(await complete(clientId, [one.voiceReferenceId]))).toMatchObject({
      copied: [],
      waiting: [],
      refused,
    });
    expect(detailOf(await prepare(clientId, [one], true))).toMatchObject({ uploads: [], refused });
    expect(MEDIA_STORE.calls.length, 'a refused file is signed nothing').toBe(before);
    const { referenceId } = started as { referenceId: string };
    expect((await as('/reference/remove', { operationId: randomUUID(), referenceId })).status).toBe(
      200,
    );
    const anew = detailOf(await prepare(clientId, [one], true))['uploads'] as { id?: string }[];
    expect(anew).toHaveLength(1);
    expect(anew[0]).not.toMatchObject({ referenceId });
  });

  it('keeps names, notes, bytes and signed URLs out of errors, logs and durable receipts', async () => {
    const logs: unknown[] = [];
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    for (const spy of spies)
      spy.mockImplementation((...args) => {
        logs.push(args);
      });
    try {
      const clientId = await createClient('Private import');
      const one = file(clientId);
      await upload(one);
      const result = await complete(clientId, [one.voiceReferenceId]);
      const durable = await harness.world.db.admin.execute(
        'select row_to_json(o)::text as row from public.operations o union all select row_to_json(a)::text from public.audit_events a',
      );
      expect(JSON.stringify([logs, result.body, durable])).not.toMatch(
        /CANARY|signed=|private-part/u,
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
