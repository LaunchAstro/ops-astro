// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosted API's way to its media store (#4003): the media gate
// (`apps/media-gate/`), which alone holds the store's key. This side holds one
// caller secret and no store credential.
//
// It is custody's `ObjectCall`, so `custodyObjectStore` works over it as over
// custody's own process, with its check that a key is the calling business's
// before anything is asked. The endpoint is derived from the sign-in issuer,
// never from a request, and no redirect is followed. The deadline becomes a
// budget just before the send; this side waits a short grace past it and then
// answers `expired`. Nothing is asked twice: a call that was sent and not
// answered has an outcome nobody knows, and the caller's own state says what
// to do about it.

import type { ObjectCall, ObjectOutcome } from '../../packages/core-custody/src/index.ts';
import { withinDeadline } from '../auth-admin/deadline.ts';
import { GRACE_MS, MOST_BUDGET_MS, mostAnswerBytes, outcomeOf } from '../media-gate/protocol.ts';
import { readBounded } from './auth/factors.ts';

export function createMediaGateClient(
  issuer: string,
  secret: string,
  send: typeof fetch = globalThis.fetch,
): ObjectCall {
  if (!/^[\w-]{43,128}$/u.test(secret))
    throw new Error('MEDIA_GATE_API_SECRET must be a random caller secret.');
  const base = new URL(issuer);
  if (
    base.protocol !== 'https:' ||
    base.username !== '' ||
    base.password !== '' ||
    base.search !== '' ||
    base.hash !== '' ||
    base.pathname !== '/auth/v1'
  )
    throw new Error('GOTRUE_URL must name the hosted HTTPS auth issuer.');
  const endpoint = new URL('/functions/v1/media-gate', base);
  return async (_credentialRef, op, operands, deadlineAt) => {
    const budgetMs = deadlineAt - Date.now();
    if (budgetMs <= 0) return { kind: 'refused', code: 'SEND_LAPSED' };
    if (!Number.isSafeInteger(budgetMs) || budgetMs > MOST_BUDGET_MS)
      return { kind: 'refused', code: 'CUSTODY_REQUEST_MALFORMED' };
    const waitMs = budgetMs + GRACE_MS;
    return await withinDeadline<ObjectOutcome>(waitMs, { kind: 'expired' }, async (signal) => {
      try {
        const response = await send(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
          body: JSON.stringify({ op, operands, budgetMs }),
        });
        const read = await readBounded(response, mostAnswerBytes(op), waitMs);
        return 'fault' in read
          ? { kind: 'lost' }
          : outcomeOf(response.status, JSON.parse(read.text));
      } catch {
        return { kind: 'lost' };
      }
    });
  };
}
