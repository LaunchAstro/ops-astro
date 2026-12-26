// SPDX-License-Identifier: AGPL-3.0-only
//
// What the local S3-shaped store (`object-store-server.ts`) says: its two
// document shapes, an object's ETag, and an object answered whole or by a
// range of its bytes.

import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const NAMESPACE = 'http://s3.amazonaws.com/doc/2006-03-01/';

export const xml = (root: string, inner: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="${NAMESPACE}">${inner}</${root}>`;

export const errorDocument = (code: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>m</Message></Error>`;

export function answer(
  response: ServerResponse,
  status: number,
  body: string | Uint8Array = '',
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, headers);
  response.end(body);
}

export async function bodyOf(request: IncomingMessage): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  for await (const chunk of request) parts.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(parts));
}

/** An object's ETag, the same on every answer that names the object, as a one-part upload's is formed. */
export const etagOf = (object: Uint8Array): string =>
  `"${createHash('md5').update(createHash('md5').update(object).digest()).digest('hex')}-1"`;

/** An object's bytes: whole, or the range a `range` header asks. */
export function rangeAnswer(response: ServerResponse, asked: string, object: Uint8Array): void {
  const range = /^bytes=(\d+)-(\d+)$/u.exec(asked);
  if (range === null) {
    answer(response, 200, object, { etag: etagOf(object) });
    return;
  }
  const first = Number(range[1]);
  const last = Math.min(Number(range[2]), object.byteLength - 1);
  answer(response, 206, object.subarray(first, last + 1), {
    'content-range': `bytes ${first}-${last}/${object.byteLength}`,
    etag: etagOf(object),
  });
}
