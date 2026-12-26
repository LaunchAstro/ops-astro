// SPDX-License-Identifier: AGPL-3.0-only
//
// One file's scan (#4004): `clean` only of the very bytes that were declared,
// that the engine read whole, under the store's own tag. Every doubt has its
// own word, and none of them is `clean`.

import { describe, expect, it } from 'vitest';
import type { Engine } from '../../apps/file-scanner/engine.ts';
import type { ObjectSource } from '../../apps/file-scanner/gate.ts';
import { scanFile } from '../../apps/file-scanner/scan.ts';
import {
  chunksOf,
  claimedScan,
  digestOf,
  engineSaying,
  FILE,
  sourceOf,
  storedFile,
  TAG,
} from './file-scanner-world.ts';

const other = new Uint8Array(FILE).fill(7);
const longer = new Uint8Array([...FILE, 1]);
const shorter = FILE.subarray(1);
const seen = (file: Uint8Array, seenTag: string | null = TAG) => ({
  seenBytes: file.byteLength,
  seenDigest: digestOf(file),
  seenTag,
});
const refused = (reason: string) => ({ kind: 'refused', reason, ...seen(FILE) });
const found = (name: string): Engine => engineSaying({ found: name });
const deferred = (reason: string) => ({ kind: 'deferred', reason });

const cases: readonly (readonly [string, ObjectSource, Engine, object])[] = [
  [
    'the declared bytes, found clean',
    sourceOf(storedFile()),
    engineSaying('clean'),
    { kind: 'clean', ...seen(FILE) },
  ],
  ['a virus', sourceOf(storedFile()), found('Win.Test.EICAR_HDB-1'), refused('virus')],
  [
    'a locked file',
    sourceOf(storedFile()),
    found('Heuristics.Encrypted.Zip'),
    refused('unreadable'),
  ],
  [
    'an over-packed file',
    sourceOf(storedFile()),
    found('Heuristics.Limits.Exceeded.MaxRecursion'),
    refused('unreadable'),
  ],
  [
    'a scan the engine itself ran out of time for',
    sourceOf(storedFile()),
    found('Heuristics.Limits.Exceeded.MaxScanTime'),
    deferred('time_out'),
  ],
  [
    'other bytes of the same length',
    sourceOf(storedFile(other)),
    engineSaying('clean'),
    { kind: 'refused', reason: 'mismatch', ...seen(other) },
  ],
  [
    'a shorter object',
    sourceOf(storedFile(shorter)),
    engineSaying('clean'),
    { kind: 'refused', reason: 'mismatch', ...seen(shorter) },
  ],
  [
    'a longer object, cut off at the first byte too many',
    sourceOf(storedFile(longer)),
    engineSaying('clean'),
    {
      kind: 'refused',
      reason: 'mismatch',
      seenBytes: longer.byteLength,
      seenDigest: null,
      seenTag: TAG,
    },
  ],
  [
    'an answer without a strong tag',
    sourceOf({ kind: 'object', tag: undefined, body: chunksOf(FILE) }),
    engineSaying('clean'),
    deferred('other'),
  ],
  ['no such object', sourceOf({ kind: 'absent' }), engineSaying('clean'), deferred('absent')],
  [
    'no link',
    sourceOf({ kind: 'failed', reason: 'link_lost' }),
    engineSaying('clean'),
    deferred('link_lost'),
  ],
  [
    'a body that breaks off',
    sourceOf({ kind: 'object', tag: TAG, body: chunksOf(FILE, true) }),
    engineSaying('clean'),
    deferred('link_lost'),
  ],
  ['an engine that is gone', sourceOf(storedFile()), engineSaying('gone'), deferred('engine_gone')],
  [
    'an engine that answers before it read the whole file',
    sourceOf(storedFile()),
    {
      ...engineSaying('clean'),
      judge: async () => await Promise.resolve({ kind: 'clean', digest: digestOf(FILE) }),
    },
    deferred('engine_gone'),
  ],
  [
    'an engine that was reached by other bytes than were sent',
    sourceOf(storedFile()),
    {
      ...engineSaying('clean'),
      judge: async (body) => {
        for await (const chunk of body) void chunk;
        return { kind: 'clean', digest: digestOf(shorter) };
      },
    },
    deferred('engine_gone'),
  ],
  [
    'an engine that throws',
    sourceOf(storedFile()),
    { ...engineSaying('clean'), judge: async () => await Promise.reject(new Error('made-up')) },
    deferred('other'),
  ],
];

describe('one file', () => {
  it.each(cases)('%s', async (_name, source, engine, outcome) => {
    expect(await scanFile(claimedScan(), { source, engine })).toEqual(outcome);
  });

  it('ends at its time and is not clean, though the engine never answers', async () => {
    const engine: Engine = {
      ...engineSaying('clean'),
      judge: async (_body, signal) =>
        await new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'gone' }));
        }),
    };
    const outcome = await scanFile(claimedScan(), {
      source: sourceOf(storedFile()),
      engine,
      mostMs: 30,
    });
    expect(outcome).toEqual(deferred('time_out'));
  });

  it('is not clean when the engine says so only after the time is up', async () => {
    const engine: Engine = {
      ...engineSaying('clean'),
      judge: async (body, signal) => {
        const said = await engineSaying('clean').judge(body, signal);
        await new Promise((resolve) => {
          setTimeout(resolve, 60);
        });
        return said;
      },
    };
    const source = sourceOf(storedFile());
    expect(await scanFile(claimedScan(), { source, engine, mostMs: 20 })).toEqual(
      deferred('time_out'),
    );
  });
});
