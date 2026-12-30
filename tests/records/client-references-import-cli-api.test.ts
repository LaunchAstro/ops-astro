// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one CLI journey checks the durable and printed results together */
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { main } from '../../apps/cli/main.ts';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';
import { serverUrl } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { createClient, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { file, scanCopies, snapshot } from './client-references-import-world.ts';
import { PDF } from './client-references-world.ts';

useClientsWorld();
const API = 'https://api.example.test';
const digests = (root: string) =>
  readdirSync(root)
    .toSorted()
    .map((name) => [name, storedDigestOf(readFileSync(join(root, name)))]);

/** The real authenticated API and the signed-object stand-in, with every other destination refused. */
const transport: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin === API) return await harness.world.api.fetch(request);
  if (url.origin !== 'https://media-double.invalid' || request.method !== 'PUT')
    throw new Error('Unexpected test destination');
  expect(request.headers.has('authorization')).toBe(false);
  const bytes = new Uint8Array(await request.arrayBuffer());
  const result = MEDIA_STORE.send('PUT', request.url, bytes);
  return new Response(null, { status: result.status });
};

describe.skipIf(serverUrl === undefined)(
  'References import through the CLI and authenticated API',
  () => {
    it('previews, copies and repeats a five-file export with unchanged source and identifier-only terminal output', async () => {
      const clients = [await createClient('CLI one'), await createClient('CLI two')] as const;
      const files = Array.from({ length: 5 }, (_, at) => file(clients[at % 2]!));
      const root = mkdtempSync(join(tmpdir(), 'reference-cli-api-'));
      chmodSync(root, 0o700);
      writeFileSync(
        join(root, 'manifest.json'),
        JSON.stringify({ format: 'ops-astro-reference-export-1', references: files }),
        { mode: 0o600 },
      );
      for (const one of files)
        writeFileSync(join(root, one.voiceReferenceId), PDF, { mode: 0o600 });
      const source = digests(root);
      const output: string[] = [];
      const errors: string[] = [];
      const io = {
        out: (line: string) => {
          output.push(line);
        },
        err: (line: string) => {
          errors.push(line);
        },
        stdin: () => Promise.resolve(''),
      };
      const env = {
        OPS_ASTRO_API_URL: API,
        OPS_ASTRO_BUSINESS: 'alpha',
        OPS_ASTRO_TOKEN: harness.world.ada.token,
      };
      vi.stubGlobal('fetch', transport);
      try {
        const before = await snapshot();
        const stores = MEDIA_STORE.calls.length;
        expect(await main(['reference.import', '--directory', root], env, io)).toBe(0);
        expect(JSON.parse(output.at(-1)!)).toMatchObject({
          applied: false,
          totals: { copied: 0, planned: 5, refused: 0 },
        });
        expect(await snapshot()).toEqual(before);
        expect(MEDIA_STORE.calls.length).toBe(stores);
        expect(await main(['reference.import', '--directory', root, '--apply'], env, io)).toBe(0);
        expect(JSON.parse(output.at(-1)!)).toMatchObject({
          applied: true,
          totals: { copied: 0, waiting: 5, skipped: 0, refused: 0 },
        });
        // Run again while they are being checked: named as waiting, and not one byte is sent.
        const sent = MEDIA_STORE.calls.length;
        expect(await main(['reference.import', '--directory', root, '--apply'], env, io)).toBe(0);
        expect(JSON.parse(output.at(-1)!)).toMatchObject({
          totals: { copied: 0, waiting: 5, skipped: 0, refused: 0 },
        });
        expect(MEDIA_STORE.calls.length).toBe(sent);
        await scanCopies(files.map((one) => one.voiceReferenceId));
        expect(await main(['reference.import', '--directory', root, '--apply'], env, io)).toBe(0);
        expect(JSON.parse(output.at(-1)!)).toMatchObject({
          totals: { copied: 0, waiting: 0, skipped: 5, refused: 0 },
        });
        expect(digests(root)).toEqual(source);
        expect(errors).toEqual([]);
        expect(JSON.stringify(output)).not.toMatch(/CANARY|media-double|\.pdf/u);
      } finally {
        vi.unstubAllGlobals();
        rmSync(root, { recursive: true, force: true });
      }
    });
  },
);
