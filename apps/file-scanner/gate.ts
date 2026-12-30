// SPDX-License-Identifier: AGPL-3.0-only
//
// The scanner's way to one stored object (#4004): a link of the hosted media
// gate (`apps/media-gate/`), asked with the scanner's own secret, and the one
// GET it allows. The scanner holds no key of the store. The tag is read from
// the headers of the very answer whose body is scanned, by custody's one rule.
//
// No redirect is followed and nothing is unpacked, so the bytes are the
// store's own. A link and an object key are never in an error or a log: a
// failure is one word. Only the store's `NoSuchKey` means there is no object;
// a missing bucket answers 404 as well.

import { storeTag } from '../../packages/core-custody/src/index.ts';
import { bytesOf } from '../media-gate/bounded.ts';
import { mostAnswerBytes, outcomeOf } from '../media-gate/protocol.ts';

/** Why a scan could not be made, in the database's words (`ops.defer_file_scan`). */
export type DeferReason = 'absent' | 'time_out' | 'link_lost' | 'engine_gone' | 'other';

export type StoredObject =
  | {
      readonly kind: 'object';
      readonly tag: string | undefined;
      readonly body: AsyncIterable<Uint8Array>;
    }
  | { readonly kind: 'absent' }
  | { readonly kind: 'failed'; readonly reason: 'link_lost' | 'other' };

export interface ObjectSource {
  open(key: string, signal: AbortSignal): Promise<StoredObject>;
}

const LINK_SECONDS = 300;
const BUDGET_MS = 10_000;
const MOST_ERROR_BYTES = 16 * 1024;
const NO_SUCH_KEY = /^(?:<\?xml[^>]*\?>)?\s*<Error>(?:(?!<Error>)[^])*<Code>NoSuchKey<\/Code>/u;
const failed = (reason: 'link_lost' | 'other'): StoredObject => ({ kind: 'failed', reason });

/** The gate's fixed address beside the hosted HTTPS sign-in issuer. */
function endpointOf(issuer: string): URL {
  const base = URL.parse(issuer);
  if (base?.protocol !== 'https:' || base.href !== `${base.origin}/auth/v1`)
    throw new Error('GOTRUE_URL must name the hosted HTTPS auth issuer.');
  return new URL('/functions/v1/media-gate', base);
}

function httpsLink(url: unknown): string | undefined {
  const link = typeof url === 'string' ? URL.parse(url) : null;
  return link?.protocol === 'https:' && link.username === '' && link.password === ''
    ? link.href
    : undefined;
}

// oxlint-disable-next-line max-lines-per-function -- one source asks for its link and reads the object behind it
export function createObjectSource(
  issuer: string,
  secret: string,
  send: typeof fetch = globalThis.fetch,
): ObjectSource {
  const endpoint = endpointOf(issuer);

  async function linkTo(key: string, whole: AbortSignal): Promise<string | StoredObject> {
    const signal = AbortSignal.any([whole, AbortSignal.timeout(BUDGET_MS + 1_000)]);
    const response = await send(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        op: 'sign_read',
        operands: { key, lifeSeconds: LINK_SECONDS },
        budgetMs: BUDGET_MS,
      }),
    });
    const read = await bytesOf(response.body, mostAnswerBytes('sign_read'), signal);
    if (read === 'too_large') return failed('link_lost');
    const outcome = outcomeOf(response.status, JSON.parse(new TextDecoder().decode(read)));
    if (outcome.kind === 'answer') return httpsLink(outcome.answer['url']) ?? failed('other');
    return failed(outcome.kind === 'refused' ? 'other' : 'link_lost');
  }

  async function objectAt(link: string, signal: AbortSignal): Promise<StoredObject> {
    const response = await send(link, {
      redirect: 'error',
      signal,
      headers: { 'accept-encoding': 'identity' },
    });
    if (response.status === 404) {
      const read = await bytesOf(response.body, MOST_ERROR_BYTES, signal);
      const absent = read !== 'too_large' && NO_SUCH_KEY.test(new TextDecoder().decode(read));
      return absent ? { kind: 'absent' } : failed('other');
    }
    if (
      response.status !== 200 ||
      response.body === null ||
      response.headers.has('content-encoding')
    ) {
      await response.body?.cancel();
      return failed('other');
    }
    // Without a stated length, a body cut off early would pass for a whole one.
    if (!/^\d+$/u.test(response.headers.get('content-length') ?? '')) {
      await response.body.cancel();
      return failed('link_lost');
    }
    return {
      kind: 'object',
      tag: storeTag(response.headers.get('etag') ?? undefined),
      body: response.body,
    };
  }

  return {
    open: async (key, signal) => {
      try {
        const link = await linkTo(key, signal);
        return typeof link === 'string' ? await objectAt(link, signal) : link;
      } catch {
        return failed('link_lost');
      }
    },
  };
}
