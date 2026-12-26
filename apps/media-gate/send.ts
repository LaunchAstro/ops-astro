// SPDX-License-Identifier: AGPL-3.0-only
//
// How the media gate sends one store request custody's code built and signed
// (#4003). A hosted function has `fetch` and no socket of its own, so it
// cannot pin the addresses custody's own process checks
// (`core-custody/src/object-send.ts`). What holds here instead: the one
// origin the settings name, HTTPS, whose certificate proves the other end
// before a byte is written; no redirect followed, any 3xx a fault; the answer
// counted as it comes and cut at its limit; one absolute deadline over all of
// it, and a transport that ignores its signal is not waited for. Nothing is
// sent twice.
//
// `fetch` does not say whether a request that failed was written, so every
// failure after it is called counts as sent.

import type { ObjectReply, ObjectSender } from '../../packages/core-custody/src/media-gate.ts';
import { bytesOf, raced } from './bounded.ts';

/** A response header as one value of at most 256 characters, or undefined. */
function oneHeader(response: Response, name: string): string | undefined {
  const value = response.headers.get(name);
  return value !== null && value.length <= 256 ? value : undefined;
}

export function sendByFetch(
  origin: string,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): ObjectSender {
  return async (request, now): Promise<ObjectReply> => {
    if (request.url.origin !== origin) return { ok: false, fault: 'forbidden', sent: false };
    const left = request.deadlineAt - now();
    if (left <= 0) return { ok: false, fault: 'lapsed', sent: false };
    const signal = AbortSignal.timeout(left);
    try {
      const response = await raced(
        fetcher(request.url, {
          method: request.method,
          // Plain bytes: an answer packed on the way would lose its length and its strong tag.
          headers: { ...request.headers, 'accept-encoding': 'identity' },
          ...(request.body === '' ? {} : { body: request.body }),
          redirect: 'manual',
          signal,
        }),
        signal,
      );
      const { status, type } = response;
      if (type === 'opaqueredirect' || (status >= 300 && status < 400)) {
        response.body?.cancel().catch(() => {});
        return { ok: false, fault: 'redirect', sent: true };
      }
      const body = request.method === 'HEAD' ? null : response.body;
      const bytes = await bytesOf(body, request.mostBytes, signal);
      if (bytes === 'too_large') return { ok: false, fault: 'too_large', sent: true };
      return {
        ok: true,
        status,
        contentLength: oneHeader(response, 'content-length'),
        contentRange: oneHeader(response, 'content-range'),
        etag: oneHeader(response, 'etag'),
        bytes,
      };
    } catch {
      return { ok: false, fault: signal.aborted ? 'timeout' : 'network', sent: true };
    }
  };
}
