// SPDX-License-Identifier: AGPL-3.0-only
//
// Made-up ends for the file scanner's cases (#4004): a store object as a body
// of chunks, an engine that reads all it is given, and a claimed scan.

import { createHash } from 'node:crypto';
import type { Engine, Judgement } from '../../apps/file-scanner/engine.ts';
import type { ObjectSource, StoredObject } from '../../apps/file-scanner/gate.ts';
import type { ClaimedScan } from '../../apps/file-scanner/scan.ts';

export const BUSINESS = '11111111-1111-4111-8111-111111111111';
export const KEY: string = ['1', '2', '3', '4']
  .map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`)
  .join('/');
export const TAG = 'made-up-tag-1';
export const FILE: Uint8Array = new TextEncoder().encode('a made-up file, in three chunks');
export const digestOf = (bytes: Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

export const claimedScan = (file: Uint8Array = FILE): ClaimedScan => ({
  scan: '55555555-5555-4555-8555-555555555555',
  claim: '66666666-6666-4666-8666-666666666666',
  key: KEY,
  bytes: file.byteLength,
  digest: digestOf(file),
});

export async function* chunksOf(bytes: Uint8Array, breaksOff = false): AsyncGenerator<Uint8Array> {
  const size = Math.ceil(bytes.byteLength / 3);
  for (let at = 0; at < bytes.byteLength; at += size) {
    if (breaksOff && at > 0) throw new Error('the connection was reset');
    // oxlint-disable-next-line no-await-in-loop -- one chunk after another
    yield await Promise.resolve(bytes.subarray(at, at + size));
  }
}

/** A file that sends one chunk and then stands still. */
export async function* standingStill(): AsyncGenerator<Uint8Array> {
  yield FILE;
  await new Promise(() => {});
}

export const sourceOf = (stored: StoredObject): ObjectSource => ({
  open: async () => await Promise.resolve(stored),
});
export const storedFile = (
  file: Uint8Array = FILE,
  tag: string | undefined = TAG,
): StoredObject => ({ kind: 'object', tag, body: chunksOf(file) });

type Said = 'clean' | { readonly found: string } | 'gone';

/** An engine that reads its whole stream, digests it, and says what it is told to. */
export function engineSaying(say: Said | ((text: string) => Said)): Engine {
  return {
    version: async () =>
      await Promise.resolve({
        name: 'ClamAV 1.4.7/27862',
        signaturesAt: new Date(Date.now() - 60 * 60_000),
      }),
    judge: async (body): Promise<Judgement> => {
      const chunks: Uint8Array[] = [];
      try {
        for await (const chunk of body) chunks.push(chunk);
      } catch {
        return { kind: 'gone' };
      }
      const whole = Buffer.concat(chunks);
      const said = typeof say === 'function' ? say(whole.toString()) : say;
      if (said === 'gone') return { kind: 'gone' };
      const digest = digestOf(whole);
      return said === 'clean'
        ? { kind: 'clean', digest }
        : { kind: 'found', name: said.found, digest };
    },
  };
}
