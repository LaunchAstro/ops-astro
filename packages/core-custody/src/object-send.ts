// SPDX-License-Identifier: AGPL-3.0-only
//
// How custody sends one media store request it built and signed itself
// (`object-message.ts`). It runs inside custody's process only.
//
// The origin is the credential's listed destination; the name is resolved
// once and the socket takes only the checked addresses (`egress.ts`), so no
// metadata, link-local or unspecified address is ever reached. No redirect is
// followed. One absolute deadline covers the whole call: the lookup, the
// connect, the write, the headers and the whole body, and progress never
// moves it. The request is written only once the socket has connected and
// only before the deadline; a call taken up after its deadline writes
// nothing. The answer is read as bytes, counted off the stream and cut at its
// limit, never decoded as text here. Of its headers, only the length, the
// content range and the ETag are kept, each as one bounded value.

import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { checkedAddresses, pinnedTo, resolveBySystem, type Resolve } from './egress-lookup.ts';

export interface ObjectRequest {
  readonly method: 'GET' | 'HEAD' | 'POST' | 'DELETE';
  readonly url: URL;
  /** Every header to send, signed: no header is the caller's. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Milliseconds on custody's clock past which nothing more is written or waited for. */
  readonly deadlineAt: number;
  readonly mostBytes: number;
}

export type SendFault = 'timeout' | 'network' | 'redirect' | 'too_large' | 'forbidden' | 'lapsed';

export type ObjectReply =
  | {
      readonly ok: true;
      readonly status: number;
      readonly contentLength: string | undefined;
      readonly contentRange: string | undefined;
      readonly etag: string | undefined;
      readonly bytes: Uint8Array;
    }
  | { readonly ok: false; readonly fault: SendFault; readonly sent: boolean };

/**
 * How one signed request leaves: this file's pinned socket in custody's own process, the
 * hosted media gate's one fixed origin there (`apps/media-gate/send.ts`).
 */
export type ObjectSender = (request: ObjectRequest, now: () => number) => Promise<ObjectReply>;

/** A response header as one value of at most 256 characters, or undefined. */
function oneHeader(response: IncomingMessage, name: string): string | undefined {
  const value = response.headers[name];
  return typeof value === 'string' && value.length <= 256 ? value : undefined;
}

/** A response read within its limit: a redirect answered, never followed. */
async function readReply(
  response: IncomingMessage,
  method: ObjectRequest['method'],
  mostBytes: number,
): Promise<ObjectReply> {
  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400) {
    response.destroy();
    return { ok: false, fault: 'redirect', sent: true };
  }
  const parts: Buffer[] = [];
  let size = 0;
  if (method !== 'HEAD') {
    for await (const chunk of response) {
      const part = chunk as Buffer;
      size += part.byteLength;
      if (size > mostBytes) {
        response.destroy();
        return { ok: false, fault: 'too_large', sent: true };
      }
      parts.push(part);
    }
  }
  return {
    ok: true,
    status,
    contentLength: oneHeader(response, 'content-length'),
    contentRange: oneHeader(response, 'content-range'),
    etag: oneHeader(response, 'etag'),
    bytes: new Uint8Array(Buffer.concat(parts)),
  };
}

/** Send one signed request to its checked addresses and read its bounded answer by the deadline. */
export async function sendObject(
  request: ObjectRequest,
  resolve: Resolve = resolveBySystem,
  now: () => number = Date.now,
): Promise<ObjectReply> {
  const left = (): number => request.deadlineAt - now();
  if (left() <= 0) return { ok: false, fault: 'lapsed', sent: false };
  const signal = AbortSignal.timeout(left());
  const addresses = await checkedAddresses(request.url, resolve, signal);
  if (addresses === 'timeout') return { ok: false, fault: 'timeout', sent: false };
  if (addresses.length === 0) return { ok: false, fault: 'forbidden', sent: false };
  if (left() <= 0) return { ok: false, fault: 'lapsed', sent: false };
  return await new Promise<ObjectReply>((settle) => {
    let sent = false;
    const failed = (): void => {
      settle({ ok: false, fault: signal.aborted ? 'timeout' : 'network', sent });
    };
    const send = request.url.protocol === 'https:' ? httpsRequest : httpRequest;
    // A socket of its own: a pooled one already connected would write before the deadline check.
    const outgoing = send(request.url, {
      method: request.method,
      headers: {
        ...request.headers,
        ...(request.body === ''
          ? {}
          : { 'content-length': String(Buffer.byteLength(request.body)) }),
      },
      lookup: pinnedTo(addresses),
      signal,
      agent: false,
    });
    outgoing.on('response', (response) => {
      readReply(response, request.method, request.mostBytes).then(settle, failed);
    });
    outgoing.on('error', failed);
    outgoing.once('socket', (socket) => {
      socket.once(request.url.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
        if (left() <= 0) {
          settle({ ok: false, fault: 'lapsed', sent: false });
          outgoing.destroy();
          return;
        }
        sent = true;
        outgoing.end(request.body);
      });
    });
  });
}

/** Custody's own sender: the system's lookup, checked and pinned. */
export const sendPinned: ObjectSender = async (request, now) =>
  await sendObject(request, undefined, now);
