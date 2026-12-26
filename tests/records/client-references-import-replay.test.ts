// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function, no-await-in-loop -- compare each import transaction with its durable state */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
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
  copied,
  file,
  prepare,
  scanCopies,
  snapshot,
  upload,
} from './client-references-import-world.ts';
import { MediaStoreDouble } from '../review/media-store-double.ts';
import { PDF, send } from './client-references-world.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { tia } from '../authority/c32-clients-world.ts';
useClientsWorld();

describe.skipIf(serverUrl === undefined)('client-references import isolation', () => {
  it('replays staging with fresh capabilities while durable receipts keep only source identities', async () => {
    const clientId = await createClient('Replay import');
    const one = file(clientId);
    const body = {
      operationId: randomUUID(),
      phase: 'prepare',
      clientId,
      files: [one],
      apply: true,
    };
    const first = await as('/reference/import', body);
    expect(first.status).toBe(200);
    const before = MEDIA_STORE.calls.length;
    const second = await as('/reference/import', body);
    expect(second.status).toBe(200);
    const uploads = detailOf(second)['uploads'] as Record<string, unknown>[];
    expect(uploads).toHaveLength(1);
    expect(MEDIA_STORE.calls.length).toBeGreaterThan(before);
    const durable = await harness.world.db.admin.execute<{ row: string }>(
      'select row_to_json(o)::text as row from public.operations o where operation_id=$1',
      [body.operationId],
    );
    expect(JSON.stringify(durable)).not.toContain('https://');
    send(uploads[0]!, PDF);
    expect((await complete(clientId, [one.voiceReferenceId])).status).toBe(200);
    // While the file is checked the first run's answer names it as waiting, and signs nothing.
    const calls = MEDIA_STORE.calls.length;
    expect(detailOf(await as('/reference/import', body))).toMatchObject({
      uploads: [],
      waiting: [one.voiceReferenceId],
      skipped: [],
    });
    expect(MEDIA_STORE.calls.length).toBe(calls);
    await scanCopies([one.voiceReferenceId]);
    expect(detailOf(await as('/reference/import', body))).toMatchObject({
      uploads: [],
      waiting: [],
      skipped: [one.voiceReferenceId],
    });
  });

  it('goes on from a file the store had joined in a finish whose answer was lost', async () => {
    const clientId = await createClient('Lost finish');
    const one = file(clientId);
    const started = await upload(one);
    const lost = vi
      .spyOn(MEDIA_STORE, 'complete')
      .mockImplementationOnce(async (key, uploadId, parts) => {
        await MediaStoreDouble.prototype.complete.call(MEDIA_STORE, key, uploadId, parts);
        return { refused: 'STORE_UNAVAILABLE' };
      });
    try {
      expect(detailOf(await complete(clientId, [one.voiceReferenceId]))).toMatchObject({
        waiting: [],
        refused: [{ voiceReferenceId: one.voiceReferenceId, code: 'STORE_REFUSED' }],
      });
    } finally {
      lost.mockRestore();
    }
    expect(detailOf(await prepare(clientId, [one], true))).toMatchObject({
      uploads: [],
      refused: [],
      waiting: [one.voiceReferenceId],
    });
    await scanCopies([one.voiceReferenceId]);
    const [row] = await harness.world.db.admin.execute<{ status: string }>(
      'select status from public.client_references where id = $1',
      [started['referenceId']],
    );
    expect(row?.status).toBe('ready');
  });

  it('does not resurrect a copied file after removal and can restage a removed pending upload', async () => {
    const clientId = await createClient('Removed copy');
    const one = file(clientId);
    const started = await upload(one);
    expect((await copied(clientId, [one.voiceReferenceId])).status).toBe(200);
    expect(
      (
        await as('/reference/remove', {
          operationId: randomUUID(),
          referenceId: started['referenceId'],
        })
      ).status,
    ).toBe(200);
    const calls = MEDIA_STORE.calls.length;
    const again = await prepare(clientId, [one], true);
    expect(detailOf(again)['skipped']).toEqual([one.voiceReferenceId]);
    expect(detailOf(again)['uploads']).toEqual([]);
    expect(MEDIA_STORE.calls.length).toBe(calls);
    expect((await as('/reference/list', { clientId })).body).toMatchObject({ references: [] });
    const pending = file(clientId);
    const staged = await prepare(clientId, [pending], true);
    const [held] = detailOf(staged)['uploads'] as Record<string, unknown>[];
    expect(
      (
        await as('/reference/remove', {
          operationId: randomUUID(),
          referenceId: held!['referenceId'],
        })
      ).status,
    ).toBe(200);
    const restaged = await prepare(clientId, [pending], true);
    const [renewed] = detailOf(restaged)['uploads'] as Record<string, unknown>[];
    expect(renewed!['referenceId']).not.toBe(held!['referenceId']);
  });

  it('rejects stored digest mismatch by source id and completes its valid neighbour', async () => {
    const clientId = await createClient('Stored digest');
    const bad = file(clientId);
    const good = file(clientId);
    const prepared = await prepare(clientId, [bad], true);
    const [held] = detailOf(prepared)['uploads'] as Record<string, unknown>[];
    send(held!, new Uint8Array(PDF.length).fill(65));
    await upload(good);
    const result = await complete(clientId, [bad.voiceReferenceId, good.voiceReferenceId]);
    expect(result.status).toBe(200);
    expect(detailOf(result)['waiting']).toEqual([good.voiceReferenceId]);
    expect(detailOf(result)['refused']).toEqual([
      expect.objectContaining({ voiceReferenceId: bad.voiceReferenceId }),
    ]);
  });

  it('requires business-wide manage and never resumes another person’s pending upload', async () => {
    const clientId = await createClient('Scoped operator');
    const one = file(clientId);
    await upload(one);
    await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
      grantTo(tx, tia, 'manage', { kind: 'party', id: clientId }, false, 'questionnaire'),
    );
    expect((await prepare(clientId, [one], true, tiaToken)).status).toBe(403);
    await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
      grantTo(tx, tia, 'manage', WHOLE_BUSINESS, false, 'questionnaire'),
    );
    const refused = await prepare(clientId, [one], true, tiaToken);
    expect(refused.status).toBe(200);
    expect(detailOf(refused)['uploads']).toEqual([]);
    expect(detailOf(refused)['refused']).toEqual([
      { voiceReferenceId: one.voiceReferenceId, code: 'NOT_FOUND' },
    ]);
    const own = file(clientId);
    const allowed = await prepare(clientId, [own], true, tiaToken);
    expect(allowed.status).toBe(200);
    expect(detailOf(allowed)['uploads']).toHaveLength(1);
  });

  it('refuses apply and preview at the closed real-data gate before storage, with no durable preview writes', async () => {
    const clientId = await createClient('Gated import');
    const one = file(clientId);
    const { admin } = harness.world.db;
    const items = GATE_ITEMS.map((item) => gateRecordBody(item));
    await admin.execute('update ops.installation set operator_business_id=$1', [
      harness.world.alpha,
    ]);
    await admin.execute(
      `insert into ops.gate_items (item,evidence,statement) select * from unnest($1::text[],$2::text[],$3::text[]) on conflict (item) do nothing`,
      [
        items.map((item) => item['item']),
        items.map((item) => item['evidence']),
        items.map((item) => item['statement'] ?? null),
      ],
    );
    await admin.execute("update ops.installation set mode='real'");
    await admin.execute("delete from ops.gate_items where item='phone-alerts'");
    const calls = MEDIA_STORE.calls.length;
    expect((await prepare(clientId, [one], true)).code).toBe('GATE_SHUT');
    const before = await snapshot();
    expect((await prepare(clientId, [one], false)).code).toBe('GATE_SHUT');
    expect(await snapshot()).toEqual(before);
    expect(MEDIA_STORE.calls.length).toBe(calls);
  });
});
