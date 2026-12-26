// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- each case follows one complete import and its receipt */
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Run } from '../../apps/cli/client.ts';
import { main } from '../../apps/cli/main.ts';
import { importReferenceExport } from '../../apps/cli/reference-import.ts';
import type { ReferenceExportFile } from '../../apps/cli/reference-export.ts';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';

const roots: string[] = [];
const bytes = Buffer.from('%PDF-1.7\nCANARY-private-import-bytes\n%%EOF');
function exported(count = 5) {
  const clients = [randomUUID(), randomUUID()] as const;
  const files: ReferenceExportFile[] = Array.from({ length: count }, (_, at) => ({
    voiceReferenceId: randomUUID(),
    clientId: clients[at % 2] ?? clients[0],
    originalName: 'CANARY-import-name.pdf',
    type: 'application/pdf',
    byteCount: bytes.length,
    digest: storedDigestOf(bytes),
    uploadedAt: '2026-01-01T00:00:00Z',
    kind: 'writing',
    direction: 'keep',
    currentFit: 'current',
    likes: 'CANARY-import-likes',
    dislikes: 'CANARY-import-dislikes',
    desiredChanges: 'CANARY-import-changes',
  }));
  const root = mkdtempSync(join(tmpdir(), 'reference-import-'));
  roots.push(root);
  chmodSync(root, 0o700);
  writeFileSync(
    join(root, 'manifest.json'),
    JSON.stringify({ format: 'ops-astro-reference-export-1', references: files }),
    { mode: 0o600 },
  );
  for (const file of files)
    writeFileSync(join(root, file.voiceReferenceId), bytes, { mode: 0o600 });
  return { root, files };
}
const snapshot = (root: string) =>
  readdirSync(root)
    .toSorted()
    .map((name) => [name, storedDigestOf(readFileSync(join(root, name)))]);
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function server() {
  const copied = new Set<string>();
  const payloads: Readonly<Record<string, unknown>>[] = [];
  const run: Run = async (_verb, payload) => {
    await Promise.resolve();
    payloads.push(payload);
    const empty = {
      copied: [],
      waiting: [],
      skipped: [],
      planned: [],
      refused: [],
      uploads: [],
    };
    if (payload['phase'] === 'complete') {
      const ids = payload['voiceReferenceIds'] as string[];
      for (const id of ids) copied.add(id);
      return { status: 200, body: { detail: { ...empty, copied: ids } } };
    }
    const files = payload['files'] as ReferenceExportFile[];
    const ids = files.map((file) => file.voiceReferenceId);
    return {
      status: 200,
      body: {
        detail: {
          ...empty,
          skipped: ids.filter((id) => copied.has(id)),
          planned: payload['apply'] === false ? ids : [],
          uploads:
            payload['apply'] === true
              ? ids
                  .filter((id) => !copied.has(id))
                  .map((voiceReferenceId) => ({
                    voiceReferenceId,
                    referenceId: randomUUID(),
                    partBytes: 64,
                    parts: [
                      {
                        partNumber: 1,
                        url: 'https://store.example.test/private-part',
                        method: 'PUT',
                      },
                    ],
                  }))
              : [],
        },
      },
    };
  };
  return { run, payloads };
}

const NONE = { copied: 0, waiting: 0, skipped: 0, planned: 0, refused: 0 };
const unfixedRefusal: Run = async () =>
  await Promise.resolve({ status: 403, body: { code: 'CANARY-import-likes' } });

describe('the copy-only References command line', () => {
  it('copies five files over two clients without changing the source and skips a second apply', async () => {
    const { root, files } = exported();
    const before = snapshot(root);
    const { run, payloads } = server();
    const transfer = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    const first = await importReferenceExport(run, root, true, transfer);
    expect(first.exit).toBe(0);
    expect(first.receipt.totals).toEqual({ ...NONE, copied: 5 });
    expect(first.receipt.copied.toSorted()).toEqual(
      files.map((file) => file.voiceReferenceId).toSorted(),
    );
    expect(payloads.filter((p) => p['phase'] === 'complete')).toHaveLength(2);
    expect(JSON.stringify(payloads)).not.toContain('CANARY-private-import-bytes');
    expect(transfer).toHaveBeenCalledTimes(5);
    for (const [, options] of transfer.mock.calls) {
      expect(options).toMatchObject({ method: 'PUT', redirect: 'error' });
      expect(options?.headers).toBeUndefined();
    }
    const again = await importReferenceExport(run, root, true, transfer);
    expect(again.receipt.totals).toEqual({ ...NONE, skipped: 5 });
    expect(transfer).toHaveBeenCalledTimes(5);
    expect(snapshot(root)).toEqual(before);
    expect(JSON.stringify(first.receipt)).not.toContain('CANARY');
  });

  it('defaults to a dry plan with no transfer or completion and unchanged source', async () => {
    const { root } = exported();
    const before = snapshot(root);
    const { run, payloads } = server();
    const transfer = vi.fn<typeof fetch>();
    const result = await importReferenceExport(run, root, false, transfer);
    expect(result.receipt.totals).toEqual({ ...NONE, planned: 5 });
    expect(transfer).not.toHaveBeenCalled();
    expect(payloads.every((p) => p['apply'] === false && p['phase'] === 'prepare')).toBe(true);
    expect(snapshot(root)).toEqual(before);
  });

  it('names each source of a refused client by the API’s fixed code and copies the other client', async () => {
    const { root, files } = exported(4);
    const refusedClient = files[0]!.clientId;
    const { run: allowed } = server();
    const run: Run = async (verb, payload) =>
      payload['clientId'] === refusedClient
        ? { status: 404, body: { code: 'NOT_FOUND', message: 'CANARY-import-name.pdf' } }
        : await allowed(verb, payload);
    const result = await importReferenceExport(
      run,
      root,
      true,
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null)),
    );
    const mine = files.filter((one) => one.clientId === refusedClient);
    expect(result.receipt.refused).toEqual(
      mine.map((one) => ({ voiceReferenceId: one.voiceReferenceId, code: 'NOT_FOUND' })),
    );
    expect(result.receipt.copied).toEqual(
      files.filter((one) => one.clientId !== refusedClient).map((one) => one.voiceReferenceId),
    );
    expect(JSON.stringify(result.receipt)).not.toContain('CANARY');
  });

  it('keeps a refusal code that is not a fixed code out of the receipt', async () => {
    const { root, files } = exported(1);
    const result = await importReferenceExport(unfixedRefusal, root, false);
    expect(result.receipt.refused).toEqual([
      { voiceReferenceId: files[0]!.voiceReferenceId, code: 'IMPORT_REFUSED' },
    ]);
  });

  it('refuses a digest mismatch by source id and still copies its valid neighbour', async () => {
    const { root, files } = exported(2);
    const bad = files[0]!;
    writeFileSync(join(root, bad.voiceReferenceId), Buffer.alloc(bytes.length, 65));
    const { run } = server();
    const result = await importReferenceExport(
      run,
      root,
      true,
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null)),
    );
    expect(result.receipt.refused).toEqual([
      { voiceReferenceId: bad.voiceReferenceId, code: 'FILE_MISMATCH' },
    ]);
    expect(result.receipt.copied).toEqual([files[1]!.voiceReferenceId]);
    expect(result.exit).toBe(1);
  });

  it('withholds errors, signed URLs, names, notes and bytes when a transfer throws', async () => {
    const { root } = exported(1);
    const { run } = server();
    const transfer = vi
      .fn<typeof fetch>()
      .mockRejectedValue(
        new Error('CANARY-private-import-bytes https://store.example.test/secret'),
      );
    const result = await importReferenceExport(run, root, true, transfer);
    expect(result.receipt.refused).toHaveLength(1);
    expect(result.receipt.copied).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/CANARY|store.example/u);
  });

  const invalidApply = 'cli: --apply takes no value; omit it for a dry run';
  const directoryOnly = 'cli: reference.import reads only --directory';
  it.each([
    ['--apply=false', invalidApply],
    ['--apply=true', invalidApply],
    ['--file=other', directoryOnly],
    ['--json={}', directoryOnly],
    ['--body-file=other', directoryOnly],
    ['--apply', 'cli: INVALID_MANIFEST'],
  ])('checks %s before reporting a broken manifest and sends nothing', async (flag, message) => {
    const { root } = exported(1);
    writeFileSync(join(root, 'manifest.json'), 'CANARY-invalid-manifest');
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', send);
    const out = vi.fn();
    const err = vi.fn();
    const exit = await main(
      ['reference.import', '--directory', root, flag],
      { OPS_ASTRO_BUSINESS: 'alpha', OPS_ASTRO_TOKEN: 'made-up-cli-token' },
      { out, err, stdin: () => Promise.resolve('') },
    );
    expect(exit).toBe(2);
    expect(send).not.toHaveBeenCalled();
    expect(out).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledExactlyOnceWith(message);
  });
});
