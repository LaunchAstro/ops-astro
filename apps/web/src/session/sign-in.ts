// SPDX-License-Identifier: AGPL-3.0-only
//
// Sign-in: a password grant against GoTrue, and the steps that find the
// login's one business (#1999 PR 3).
//
// The application never mints, signs or inspects a token. It posts the
// credentials to the identity provider's own endpoint and keeps whatever comes
// back; the API verifies the signature. That is what "local test credentials
// must use its normal verification entry" means in the acceptance checklist —
// a development bypass that accepted an actor header would prove nothing about
// the production path (N7).
//
// **The page names no business.** The provider's token goes to the API's
// sign-in steps as a bearer (`SIGN_IN_PATHS`): `business` answers the login's
// one business key once its factor and standing there are proved, `factor`
// takes the authenticator code, and `abandon` ends a half-made sign-in. The
// key comes back only to be the address prefix; it is never typed or shown
// before the person lands. The step calls are `sign-in-route.ts`; the cookie
// trade, typed the same way, is here, beside the rewrite it keeps in order.

import { signIn, type SignInRequest } from './password-grant.ts';
import { refusalOf, send, STEP_TIMING } from './sign-in-route.ts';
import { PREFIX, SESSION_HEADER, SESSION_PATH } from '../../../../packages/core-wire/src/index.ts';

export { signIn, type SignInRequest, type SignInResult } from './password-grant.ts';
export {
  abandonSignIn,
  askBusiness,
  giveCode,
  STEP_TIMING,
  type BusinessAnswer,
  type CodeAnswer,
} from './sign-in-route.ts';

/** Where the API is served from: empty for the page's own origin. */
export interface ApiRoute {
  readonly apiOrigin: string;
  readonly fetch: typeof globalThis.fetch;
}

/** Sign-outs still on their way to the API, and a count of sign-ins and outs. */
const signingOut = new Set<Promise<unknown>>();
let latest = 0;
/**
 * A session written again once a sign-out landed, sent and still unanswered, by the cookie id it
 * sets: that session's own sign-out waits for it, and no other session's does.
 */
const rewriting = new Map<string, Promise<unknown>>();
/** Cookies a half-made sign-in's cleanup has ended: a rewrite not yet sent never sets one again. */
const endedCookies = new Set<string>();
/** Rewrites not yet sent, by token, while they wait: `letGo` holds one back, its id named or not. */
const waiting = new Map<string, { letGo: boolean }>();
/** The page has let the attempt with this token go (Cancel, a refusal, the page going). */
export function letGo(token: string): void {
  const rewrite = waiting.get(token);
  if (rewrite !== undefined) rewrite.letGo = true;
}

/**
 * The browser's sign-in: the password grant, then the token straight to the
 * API, which keeps it as an `HttpOnly` session cookie no script reads (S0-6c).
 * What comes back is the person the cookie is, as the API names them, never
 * the token. The command line calls `signIn` and keeps its bearer instead.
 */
export async function openSession(
  request: SignInRequest & ApiRoute,
): Promise<
  | { readonly ok: true; readonly sessionId?: string }
  | { readonly ok: false; readonly because: string }
> {
  const result = await signIn(request);
  if (!result.ok) return result;
  const mine = ++latest;
  const traded = tradeForCookie(request, result.token);
  rewriteOnceSignedOut(
    request,
    result.token,
    mine,
    traded.then((named) => (named.ok ? { id: named.sessionId } : undefined)),
  );
  return await traded;
}

/**
 * A sign-out still in flight that names no session may clear the cookie just
 * written when it lands, so once it has, the session is written again, unless
 * a later sign-in or sign-out has had its say or the page has let the attempt
 * go. The rewrite is listed by the cookie id it sets, so that session's own end
 * waits for it.
 */
function rewriteOnceSignedOut(
  route: ApiRoute,
  token: string,
  mine: number,
  named: Promise<{ readonly id?: string | undefined } | undefined>,
): void {
  if (signingOut.size === 0) return;
  const landed = Promise.allSettled(signingOut);
  const mark = { letGo: false };
  waiting.set(token, mark);
  void (async () => {
    await landed;
    // The rewrite sets the cookie the trade named (the id is the token's own).
    // A trade that failed wrote no cookie, and the page has let its attempt go: nothing to write.
    const trade = await named;
    if (waiting.get(token) === mark) waiting.delete(token);
    if (mark.letGo || latest !== mine || trade === undefined) return;
    const { id } = trade;
    if (id !== undefined && endedCookies.has(id)) return;
    // Bounded like every sign-in call. Sent whether or not the trade named its id, as
    // before; listed by the id when it did, so that cookie's own end waits for it.
    const sent = toApi(route, SESSION_PATH, { authorization: `Bearer ${token}` }, undefined, false);
    if (id === undefined) return;
    rewriting.set(id, sent);
    await sent;
    if (rewriting.get(id) === sent) rewriting.delete(id);
  })();
}

/** GoTrue's answer to a wrong password: the one message every refusal before landing shows. */
export const NOT_SIGNED_IN = 'Invalid login credentials';

/** The cookie trade, typed: a usable cookie id, a refusal, or no usable answer. */
export type Trade =
  | { readonly answer: 'issued'; readonly sessionId: string }
  | { readonly answer: 'refused' | 'unavailable' };

/** A session id as the API makes one (`sessionIdOf`). */
const SESSION_ID = /^[0-9a-f]{32}$/u;
/**
 * The token traded for this tab's session cookie, typed: only a 2xx naming a
 * cookie id the API could have made is a cookie the page may go on with. The
 * rewrite after a sign-out in flight is `openSession`'s, by the same id.
 */
export async function adoptToken(route: ApiRoute, token: string): Promise<Trade> {
  const mine = ++latest;
  const traded = tradeTyped(route, token);
  rewriteOnceSignedOut(
    route,
    token,
    mine,
    traded.then((trade) => (trade.answer === 'issued' ? { id: trade.sessionId } : undefined)),
  );
  return await traded;
}

async function tradeTyped(route: ApiRoute, token: string): Promise<Trade> {
  const response = await send(
    route,
    SESSION_PATH,
    { authorization: `Bearer ${token}` },
    {
      signal: AbortSignal.timeout(STEP_TIMING.answerWithinMs),
    },
  );
  if (response === undefined) return { answer: 'unavailable' };
  const body: unknown = await response.json().catch(() => {});
  if (!response.ok) {
    const refused = refusalOf({ status: response.status, body }) !== undefined;
    return { answer: refused ? 'refused' : 'unavailable' };
  }
  const sessionId = (body as { session?: unknown } | undefined)?.session;
  return typeof sessionId === 'string' && SESSION_ID.test(sessionId)
    ? { answer: 'issued', sessionId }
    : { answer: 'unavailable' };
}

/** A provider token handed to the API for this tab's session cookie, and the id it named it. */
export async function tradeForCookie(
  route: ApiRoute,
  token: string,
): Promise<
  | { readonly ok: true; readonly sessionId?: string }
  | { readonly ok: false; readonly because: string }
> {
  const answer = await toApi(route, SESSION_PATH, { authorization: `Bearer ${token}` });
  if (answer === undefined) return { ok: false, because: 'The API did not accept the sign-in.' };
  const body: unknown = await answer.json().catch(() => {});
  const sessionId = (body as { session?: unknown } | undefined)?.session;
  return typeof sessionId === 'string' ? { ok: true, sessionId } : { ok: true };
}

/** The API clears the named sign-in's cookie and no other. */
export async function endCookie(route: ApiRoute, sessionId: string): Promise<void> {
  await toApi(route, `${SESSION_PATH}/end`, { [SESSION_HEADER]: sessionId });
}

/**
 * Sign this tab out. First its sign-in ends for every business, at the API and
 * the provider (C58), on the person prefix: the only path its cookie is sent
 * to. Then the API clears the cookie. The page can do neither itself.
 */
export async function signOut(
  request: ApiRoute & { readonly sessionId?: string; readonly businessKey?: string },
): Promise<void> {
  latest += 1;
  // This session's own write, already sent, would set its cookie again after the end clears it.
  // The revocation does not wait for it: a revoked bearer back in a cookie admits nothing.
  const written = request.sessionId === undefined ? undefined : rewriting.get(request.sessionId);
  const named = request.sessionId === undefined ? {} : { [SESSION_HEADER]: request.sessionId };
  const { businessKey } = request;
  const account = `${PREFIX.person}${encodeURIComponent(businessKey ?? '')}/account/sessions`;
  const sent = (async () => {
    if (request.sessionId !== undefined && businessKey !== undefined) {
      await toApi(request, `${account}/sign-out`, named, '{}');
    }
    await written;
    return await toApi(request, `${SESSION_PATH}/end`, named);
  })();
  signingOut.add(sent);
  await sent;
  signingOut.delete(sent);
}

/**
 * Sign out the sign-in a tab has just forgotten (C23): its business key too,
 * so the API ends it where its cookie is sent (C58).
 */
export async function signOutOf(
  route: ApiRoute,
  ended: { readonly sessionId?: string; readonly businessKey: string },
): Promise<void> {
  const named = ended.sessionId === undefined ? {} : { sessionId: ended.sessionId };
  await signOut({
    apiOrigin: route.apiOrigin,
    fetch: route.fetch,
    ...named,
    businessKey: ended.businessKey,
  });
}

/**
 * A half-made sign-in's cookie, ended by its cleanup (`sign-in-cleanup.ts`):
 * first its sign-in in every business and at the provider (C58), then, apart,
 * the cookie itself. Each says whether the API answered it; the cleanup sends
 * the cookie's end once the account's has settled, or both at once when the
 * page is going away. Neither moves `latest`
 * or joins `signingOut`: both name their session, so neither can clear a
 * newer sign-in's cookie, and a newer sign-in's rewrite goes on.
 */
export async function endAccountSession(
  route: ApiRoute,
  left: { readonly sessionId: string; readonly businessKey: string },
  keepalive: boolean,
): Promise<boolean> {
  const account = `${PREFIX.person}${encodeURIComponent(left.businessKey)}/account/sessions`;
  const named = { [SESSION_HEADER]: left.sessionId, 'content-type': 'application/json' };
  const response = await send(route, `${account}/sign-out`, named, {
    body: '{}',
    signal: AbortSignal.timeout(STEP_TIMING.answerWithinMs),
    keepalive,
  });
  // Refused (its abandon landed first, or its standing has ended): the session admits nothing
  // there, so nothing is left for this route to end, and sending it again changes nothing. A
  // timeout or too many requests is no answer yet, and is sent again.
  const later =
    response === undefined || response.status >= 500 || [408, 429].includes(response.status);
  return !later;
}

/**
 * The named cookie's end, after any rewrite of that same cookie already sent;
 * one not yet sent, waiting on a sign-out in flight, is never sent.
 */
export async function endNamedCookie(
  route: ApiRoute,
  sessionId: string,
  keepalive: boolean,
): Promise<boolean> {
  endedCookies.add(sessionId);
  await rewriting.get(sessionId);
  const named = { [SESSION_HEADER]: sessionId };
  return (await toApi(route, `${SESSION_PATH}/end`, named, undefined, keepalive)) !== undefined;
}

/** One call to the session route (`send`), kept only when the API accepted it. */
async function toApi(
  request: ApiRoute,
  path: string,
  extra: Readonly<Record<string, string>> = {},
  body?: string,
  /** Cleanup's calls: sent to outlive the page, and no answer in time is no answer. */
  cleanup?: boolean,
): Promise<Response | undefined> {
  const json = body === undefined ? {} : { 'content-type': 'application/json' };
  const timed =
    cleanup === undefined
      ? {}
      : { signal: AbortSignal.timeout(STEP_TIMING.answerWithinMs), keepalive: cleanup };
  const response = await send(
    request,
    path,
    { ...extra, ...json },
    {
      ...(body === undefined ? {} : { body }),
      ...timed,
    },
  );
  return response?.ok === true ? response : undefined;
}
