// SPDX-License-Identifier: AGPL-3.0-only
//
// The page's calls for a renewable sign-in (`docs/local/API.md`, "A renewable
// sign-in"): the trade's ask, the renewal and the give-back at sign-out. The
// cookie is `HttpOnly` and sent only under `/api/b/`, so both renewal calls go
// to the person prefix of the session's business, named by the session header,
// with the CSRF header `send` adds. Each answer is read into a closed set, so
// anything the page did not expect is unavailable, never an ending.

import { PREFIX, SESSION_HEADER } from '../../../../packages/core-wire/src/index.ts';
import type { WireRefusal } from '../operations/results.ts';
import { ACCESS_ENDED, SESSION_ENDED } from '../operations/session-endings.ts';
import { refusalOf, send, STEP_TIMING } from './sign-in-route.ts';
import type { ApiRoute } from './sign-in.ts';

/**
 * A trade that asks the API for a renewable cookie (`POST /api/session` with
 * `renewable: true`) in the business the server named, carrying the password
 * grant's refresh token only when no code step kept one on the server. The
 * token goes in that one body and the page keeps it nowhere.
 */
export interface RenewAsk {
  readonly businessKey: string;
  readonly refreshToken?: string;
}

/** The trade's body and its content type, or neither for today's trade. */
export function askedBy(renew: RenewAsk | undefined): {
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
} {
  if (renew === undefined) return { headers: {} };
  const { businessKey, refreshToken } = renew;
  const token = refreshToken === undefined ? {} : { refreshToken };
  const body = JSON.stringify({ renewable: true, businessKey, ...token });
  return { headers: { 'content-type': 'application/json' }, body };
}

/** A renewable session as the calls name it. */
export interface Renewing {
  readonly businessKey: string;
  readonly sessionId: string;
}

/** The renewal's answer: the token's end and the idle end, in the page's clock, or why not. */
export type Renewal =
  | { readonly answer: 'renewed'; readonly expiresAtMs: number; readonly idleEndsAtMs: number }
  | { readonly answer: 'ended'; readonly refusal: WireRefusal }
  | { readonly answer: 'unavailable' };

const accountPath = (businessKey: string): string =>
  `${PREFIX.person}${encodeURIComponent(businessKey)}/account/sessions`;

/**
 * The server's clock less the page's, from the answer's `Date`, so a page
 * whose clock is off still warns and ends at the server's times; nothing when
 * the answer has no readable one.
 */
function skewMs(response: Response, sentAt: number): number {
  const said = Date.parse(response.headers.get('date') ?? '');
  return Number.isFinite(said) ? said - sentAt : 0;
}

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/**
 * `POST …/account/sessions/renew`: renews the cookie's token once it is near
 * its end and records the input the page reports (`inputSecondsAgo`, whole
 * seconds since the person's latest input); with none, it records nothing.
 * A refusal that ends a session (`SESSION_ENDED`, access ended) is `ended`;
 * anything else, a 503 or no answer, is `unavailable` and ends nothing.
 */
export async function renewSession(
  route: ApiRoute,
  renewing: Renewing,
  inputSecondsAgo?: number,
): Promise<Renewal> {
  const sentAt = Date.now();
  const body = inputSecondsAgo === undefined ? {} : { inputSecondsAgo };
  const response = await send(
    route,
    `${accountPath(renewing.businessKey)}/renew`,
    { [SESSION_HEADER]: renewing.sessionId, 'content-type': 'application/json' },
    { body: JSON.stringify(body), signal: AbortSignal.timeout(STEP_TIMING.answerWithinMs) },
  );
  if (response === undefined) return { answer: 'unavailable' };
  const answered: unknown = await response.json().catch(() => {});
  if (response.ok) {
    const { expiresAt, idleEndsAt } = (answered ?? {}) as Record<string, unknown>;
    if (!whole(expiresAt) || !whole(idleEndsAt)) return { answer: 'unavailable' };
    const skew = skewMs(response, sentAt);
    return {
      answer: 'renewed',
      expiresAtMs: expiresAt * 1000 - skew,
      idleEndsAtMs: idleEndsAt * 1000 - skew,
    };
  }
  const refusal = refusalOf({ status: response.status, body: answered });
  const ends =
    refusal !== undefined &&
    ((response.status === 401 && SESSION_ENDED.has(refusal.code)) ||
      (response.status === 403 && refusal.code === ACCESS_ENDED));
  return ends ? { answer: 'ended', refusal } : { answer: 'unavailable' };
}

/**
 * `POST …/account/sessions/renew/end` at sign-out: the session ends in every
 * business, even with an expired token, and the answer deletes the renewable
 * cookie, so no copy of it renews after the sign-out. True once answered.
 */
export async function giveBack(
  route: ApiRoute,
  renewing: Renewing,
  keepalive = false,
): Promise<boolean> {
  const response = await send(
    route,
    `${accountPath(renewing.businessKey)}/renew/end`,
    { [SESSION_HEADER]: renewing.sessionId, 'content-type': 'application/json' },
    { body: '{}', signal: AbortSignal.timeout(STEP_TIMING.answerWithinMs), keepalive },
  );
  return response?.ok === true;
}
