// SPDX-License-Identifier: AGPL-3.0-only
//
// The API's sign-in steps as the page calls them (#1999 PR 3, the routes of
// PR 1, `SIGN_IN_PATHS`): `business` names the login's one business once its
// factor and standing there are proved, `factor` takes the authenticator code,
// and `abandon` ends a half-made sign-in. Each is one POST with the attempt's
// own bearer, never a cookie, and each answer is read into a closed set, so
// anything the page did not expect reads as unavailable, never as success.

import {
  CSRF_HEADER,
  SIGN_IN_PATHS,
  SIGN_IN_REFUSED_PATH,
} from '../../../../packages/core-wire/src/index.ts';
import { isWireRefusal, type WireRefusal } from '../operations/results.ts';
import type { SignInResult } from './password-grant.ts';
import type { ApiRoute } from './sign-in.ts';

/** The `business` step's answer, read into a closed set. */
export type BusinessAnswer =
  | { readonly answer: 'business'; readonly key: string }
  | { readonly answer: 'code' | 'refused' | 'expired' | 'unavailable' };

/** The `factor` step's answer: the upgraded token, the act's own words, or the step's end. */
export type CodeAnswer =
  | { readonly answer: 'token'; readonly token: string }
  | { readonly answer: 'wrong'; readonly because: string }
  | { readonly answer: 'refused' | 'expired' | 'unavailable' };

/** How long a sign-in call may stay unanswered before it counts as no answer. */
export const STEP_TIMING = { answerWithinMs: 10_000 };

export interface Sent {
  readonly status: number;
  readonly body: unknown;
}

/**
 * The sign-in's one call to the API, for these steps and the cookie trade and
 * end in `sign-in.ts`: a POST with the header the CSRF check asks for, never
 * following a redirect to another origin (#1356). Any answer is kept, so the
 * caller reads the refusal; no answer at all is `undefined`.
 */
export async function send(
  route: ApiRoute,
  path: string,
  headers: Readonly<Record<string, string>>,
  init: Omit<RequestInit, 'method' | 'headers' | 'redirect'> = {},
): Promise<Response | undefined> {
  try {
    return await route.fetch(`${route.apiOrigin}${path}`, {
      ...init,
      method: 'POST',
      headers: { ...headers, [CSRF_HEADER]: '1' },
      redirect: 'error',
    });
  } catch {
    return undefined;
  }
}

/** One step with the attempt's own bearer: no cookie, and no answer in time is no answer. */
async function toStep(
  route: ApiRoute,
  path: string,
  token: string,
  body: unknown = {},
  keepalive = false,
): Promise<Sent | undefined> {
  const bearer = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const response = await send(route, path, bearer, {
    body: JSON.stringify(body),
    credentials: 'omit',
    signal: AbortSignal.timeout(STEP_TIMING.answerWithinMs),
    ...(keepalive ? { keepalive: true } : {}),
  });
  if (response === undefined) return;
  return { status: response.status, body: await response.json().catch(() => {}) };
}

const words = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [];

/** The refusal a call answered with, when it is one: the API's own shape, checked before it is read. */
export function refusalOf(sent: Sent | undefined): WireRefusal | undefined {
  const body = sent?.body;
  return isWireRefusal(body) ? body : undefined;
}

/** The step's own end of the sign-in: 401 on the two codes every step shares. */
function refusedOrExpired(sent: Sent | undefined): 'refused' | 'expired' | undefined {
  const code = sent?.status === 401 ? refusalOf(sent)?.code : undefined;
  if (code === 'AUTH_UNKNOWN_LOGIN') return 'refused';
  return code === 'AUTH_SESSION_EXPIRED' ? 'expired' : undefined;
}

/** `business`: the login's one business key, or why there is none yet. */
export async function askBusiness(route: ApiRoute, token: string): Promise<BusinessAnswer> {
  const sent = await toStep(route, SIGN_IN_PATHS.business, token);
  if (sent?.status === 200) {
    const { answer, key } = (sent.body ?? {}) as { answer?: unknown; key?: unknown };
    if (answer === 'business' && typeof key === 'string' && key !== '') return { answer, key };
    return { answer: answer === 'code' ? 'code' : 'unavailable' };
  }
  return { answer: refusedOrExpired(sent) ?? 'unavailable' };
}

/**
 * `factor`: the authenticator code for the token's session, answered by the
 * upgraded token. It asks the API to keep the session's refresh token for a
 * renewable trade (`renewable: true`); a server that does not renew keeps none.
 */
export async function giveCode(route: ApiRoute, token: string, code: string): Promise<CodeAnswer> {
  const sent = await toStep(route, SIGN_IN_PATHS.factor, token, { code, renewable: true });
  if (sent?.status === 200) {
    const { accessToken } = (sent.body ?? {}) as { accessToken?: unknown };
    return typeof accessToken === 'string' && accessToken !== ''
      ? { answer: 'token', token: accessToken }
      : { answer: 'unavailable' };
  }
  const end = refusedOrExpired(sent);
  if (end !== undefined) return { answer: end };
  const refusal = refusalOf(sent);
  // The act's own refusal (a wrong code, say): its words, and the code step stays.
  if (refusal !== undefined && sent !== undefined && sent.status < 500) {
    // Its words as the page shows them: only the strings among its names and fixes.
    const names = words(refusal.names);
    const named = names.length === 0 ? '' : ` (${names.join(', ')})`;
    return {
      answer: 'wrong',
      because: [`${refusal.code}${named}.`, ...words(refusal.fixes)].join(' '),
    };
  }
  return { answer: 'unavailable' };
}

/** `abandon`: ends the half-made sign-in the token names; true once the API has answered it. */
export async function abandonSignIn(
  route: ApiRoute,
  token: string,
  keepalive = false,
): Promise<boolean> {
  const sent = await toStep(route, SIGN_IN_PATHS.abandon, token, {}, keepalive);
  return sent?.status === 200;
}

/**
 * Tells the API the provider refused this email's password (#1452), so
 * repeated ones raise the failed sign-in alert. Only the provider's 400 is a
 * refused password. Nothing waits for it and nothing reads its answer, and it
 * outlives the page: what the person sees is the same whether it lands or not.
 */
export function reportRefused(route: ApiRoute, email: string, granted: SignInResult): void {
  if (granted.ok || granted.status !== 400) return;
  void send(
    route,
    SIGN_IN_REFUSED_PATH,
    { 'content-type': 'application/json' },
    {
      body: JSON.stringify({ email }),
      credentials: 'omit',
      keepalive: true,
      signal: AbortSignal.timeout(STEP_TIMING.answerWithinMs),
    },
  );
}
