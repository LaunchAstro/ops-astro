// SPDX-License-Identifier: AGPL-3.0-only
//
// One claimed file, from its link to its verdict (#4004). The stream given to
// the engine is counted and hashed as it passes, so the size, the digest, the
// tag and the verdict are all of one answer of the store.
//
// `clean` is the last thing left once every doubt is out: the whole body came,
// within the time, with the declared length and digest, the engine read those
// same bytes and found nothing, and the answer had a strong tag. A technical
// failure is deferred, never clean and never a refusal; that holds for the
// engine's own time limit too, though it reports it like its other limits.

import { createHash } from 'node:crypto';
import type { Engine, Judgement } from './engine.ts';
import type { DeferReason, ObjectSource } from './gate.ts';

export interface ClaimedScan {
  readonly scan: string;
  readonly claim: string;
  readonly key: string;
  readonly bytes: number;
  readonly digest: string;
}

export interface Seen {
  readonly seenBytes: number;
  /** Null when the object was cut off as too long, so that no digest of the whole exists. */
  readonly seenDigest: string | null;
  readonly seenTag: string | null;
}
export type Outcome =
  | ({ readonly kind: 'clean' } & Seen)
  | ({ readonly kind: 'refused'; readonly reason: 'virus' | 'unreadable' | 'mismatch' } & Seen)
  | { readonly kind: 'deferred'; readonly reason: DeferReason };

export interface ScanEnds {
  readonly source: ObjectSource;
  readonly engine: Engine;
  /** The most one file may take, from asking for its link to its verdict. */
  readonly mostMs?: number;
}

const MOST_SCAN_MS = 120_000;
const TIME_LIMIT = 'Heuristics.Limits.Exceeded.MaxScanTime';
const UNREADABLE = /^Heuristics\.(?:Limits\.Exceeded|Encrypted)\b/u;
const deferred = (reason: DeferReason): Outcome => ({ kind: 'deferred', reason });

/** The body as it passes to the engine, and what was seen of it. */
function counted(body: AsyncIterable<Uint8Array>, declaredBytes: number) {
  const hash = createHash('sha256');
  const seen = { bytes: 0, digest: undefined as string | undefined, tooLong: false, broke: false };
  async function* passing(): AsyncGenerator<Uint8Array> {
    try {
      for await (const chunk of body) {
        seen.bytes += chunk.byteLength;
        seen.tooLong = seen.bytes > declaredBytes;
        if (seen.tooLong) break;
        hash.update(chunk);
        yield chunk;
      }
    } catch (error) {
      seen.broke = true;
      throw error;
    }
    if (seen.tooLong) throw new Error('longer than declared');
    seen.digest = `sha256:${hash.digest('hex')}`;
  }
  return { seen, passing: passing() };
}

function verdictOn(judgement: Judgement, seen: Seen): Outcome {
  if (judgement.kind === 'gone' || judgement.digest !== seen.seenDigest)
    return deferred('engine_gone');
  if (judgement.kind === 'clean') return { kind: 'clean', ...seen };
  if (judgement.name === TIME_LIMIT) return deferred('time_out');
  const reason = UNREADABLE.test(judgement.name) ? 'unreadable' : 'virus';
  return { kind: 'refused', reason, ...seen };
}

async function scanned(
  claimed: ClaimedScan,
  { source, engine }: ScanEnds,
  signal: AbortSignal,
): Promise<Outcome> {
  const object = await source.open(claimed.key, signal);
  if (signal.aborted) return deferred('time_out');
  if (object.kind === 'absent') return deferred('absent');
  if (object.kind === 'failed') return deferred(object.reason);
  const { tag } = object;
  if (tag === undefined) return deferred('other');
  const { seen, passing } = counted(object.body, claimed.bytes);
  const judgement = await engine.judge(passing, signal);
  const mismatch = (seenDigest: string | null): Outcome => ({
    kind: 'refused',
    reason: 'mismatch',
    seenBytes: seen.bytes,
    seenDigest,
    seenTag: tag,
  });
  if (signal.aborted) return deferred('time_out');
  if (seen.tooLong) return mismatch(null);
  if (seen.broke) return deferred('link_lost');
  // The engine answered, or went, before the whole file had passed.
  if (seen.digest === undefined) return deferred('engine_gone');
  if (seen.bytes !== claimed.bytes || seen.digest !== claimed.digest) return mismatch(seen.digest);
  return verdictOn(judgement, { seenBytes: seen.bytes, seenDigest: seen.digest, seenTag: tag });
}

export async function scanFile(claimed: ClaimedScan, ends: ScanEnds): Promise<Outcome> {
  const signal = AbortSignal.timeout(ends.mostMs ?? MOST_SCAN_MS);
  try {
    return await scanned(claimed, ends, signal);
  } catch {
    return deferred(signal.aborted ? 'time_out' : 'other');
  }
}
