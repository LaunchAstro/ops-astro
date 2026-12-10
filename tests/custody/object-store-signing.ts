// SPDX-License-Identifier: AGPL-3.0-only
//
// How the local S3-shaped store (`object-store-server.ts`) checks a request
// as S3 does: a header-signed call by its recomputed `authorization` over
// its date, its payload hash and the headers it signs; a presigned part or
// read by its recomputed signature and its life. Each check is recomputed
// with the store's own copy of the key pair, never read from the request.

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  signedHeaders,
  SIGNATURE,
  transferSignature,
} from '../../packages/core-custody/src/object-signature.ts';

export const BUCKET = 'review-media';
export const KEY_ID = 'MEDIAKEYID00000000001';

/** The store's own copy of the key pair. */
export interface StoreKey {
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

const sha = (body: Uint8Array | string): string => createHash('sha256').update(body).digest('hex');
const DATED = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/u;

function dateOf(stamp: string): Date | undefined {
  const at = DATED.exec(stamp)?.slice(1).map(Number);
  if (at === undefined) return undefined;
  const [y = 0, mo = 1, d = 0, h = 0, mi = 0, s = 0] = at;
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

function sameBytes(given: Buffer, want: Buffer): boolean {
  return given.length === want.length && timingSafeEqual(given, want);
}

/** A header-signed request whose date, payload hash and `authorization` are all as S3 recomputes them. */
export function headerSignedBy(
  key: StoreKey,
  request: IncomingMessage,
  url: URL,
  body: Uint8Array,
): boolean {
  const at = dateOf(String(request.headers['x-amz-date'] ?? ''));
  const hash = String(request.headers['x-amz-content-sha256'] ?? '');
  if (at === undefined || hash !== sha(body)) return false;
  const extra: Record<string, string> = {};
  for (const name of ['range', 'content-type']) {
    const value = request.headers[name];
    if (typeof value === 'string') extra[name] = value;
  }
  const expected = signedHeaders(key, {
    method: request.method as 'GET',
    host: String(request.headers.host),
    path: url.pathname,
    query: [...url.searchParams.entries()],
    headers: extra,
    payloadHash: hash,
    at,
  });
  return sameBytes(
    Buffer.from(String(request.headers.authorization ?? '')),
    Buffer.from(expected['authorization'] ?? ''),
  );
}

/** A presigned URL whose signature S3 recomputes the same and whose life has not run out. */
export function presignedBy(key: StoreKey, origin: string, method: string, url: URL): boolean {
  const given = Buffer.from(url.searchParams.get(SIGNATURE) ?? '', 'hex');
  const want = Buffer.from(
    transferSignature({ endpoint: origin, bucket: BUCKET, ...key }, method, url),
    'hex',
  );
  const at = dateOf(url.searchParams.get('X-Amz-Date') ?? '');
  const life = Number(url.searchParams.get('X-Amz-Expires'));
  return sameBytes(given, want) && at !== undefined && Date.now() <= at.getTime() + life * 1000;
}
