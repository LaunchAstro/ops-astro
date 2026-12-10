// SPDX-License-Identifier: AGPL-3.0-only
//
// What a sign-in the page did not finish leaves behind, ended (#1999 D4).
//
// An attempt the page leaves (Cancel, leaving the page, a refusal, a newer
// attempt) can hold a provider token and, once traded, a session cookie. Its
// cleanup is a tab-level entry that outlives the sign-in page, one per
// attempt, holding separate duties: **abandon** (the token's half-made
// session, `/api/session/abandon`) and, once the attempt has a cookie,
// **account** (its sign-in ended in every business and at the provider, C58)
// and **cookie** (the named cookie cleared). Each duty is done only when the
// API answers it; one that fails, or is not answered in time, is sent again
// after a pause, and after the last pause it is dropped.
//
// **What it cannot promise.** A page destroyed before its requests reach the
// API, or a duty that fails every time, leaves the provisional session. Its
// token lived only in that page's memory and lapses at its `exp`; the refresh
// token was never read; a cookie it was issued is named by an id only that
// page knew, so no request names it and it admits nothing once the token
// lapses, until the browser drops it. Ending such sessions without the page
// would need the server to sweep them: not this module.

import { PREFIX, SESSION_HEADER } from '../../../../packages/core-wire/src/index.ts';
import { abandonSignIn, endNamedCookie, letGo, type ApiRoute } from './sign-in.ts';
import { send as sendStep, STEP_TIMING } from './sign-in-route.ts';

/**
 * A half-made sign-in's cookie, ended by its cleanup (below):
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
  const response = await sendStep(route, `${account}/sign-out`, named, {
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

/** What one attempt left: its token, and once traded its business and cookie id. */
export interface Left {
  readonly token?: string;
  readonly key?: string;
  readonly sessionId?: string;
}

type Duty = 'abandon' | 'account' | 'cookie';
/** How the page parts with an attempt: it stays (a refusal), the person cancels, or the page goes. */
export type Departure = 'stays' | 'cancels' | 'leaves';
type State = 'owed' | 'sent' | 'done' | 'dropped';

interface Entry {
  route: ApiRoute;
  left: Left;
  readonly states: Map<Duty, State>;
  readonly tries: Map<Duty, number>;
}

/** The pauses before each try again; the last one past, a duty is dropped. Tests shorten them. */
export const CLEANUP_TIMING: { retryAfterMs: readonly number[] } = {
  retryAfterMs: [2_000, 8_000, 30_000],
};

/** Every attempt's cleanup still owed, by the attempt it ends. */
const entries = new Map<object, Entry>();
/** Cleanups finished: a late call for the same attempt sends only a duty it never had. */
const settled = new WeakMap<object, Entry>();

/**
 * The page going away sends every duty still owed, of every attempt, at once
 * and `keepalive`: a cookie end waiting on its account's end after a Cancel
 * would otherwise never be sent, since a page gone sends nothing later.
 */
function leaving(): void {
  for (const [attempt, entry] of entries) {
    for (const [duty, state] of entry.states) {
      if (state === 'owed') send(attempt, entry, duty, true);
    }
  }
}
let listening = false;

/**
 * End what `attempt` left. Called again for the same attempt with more (a
 * cookie its late trade answered with), the new duties are sent at once. The
 * cookie's end waits for the account's, since the account route finds the
 * session by that cookie, on Cancel as on a refusal; only a page going away
 * (`leaves`) sends all at once, since a page gone sends nothing later. A
 * Cancel and a page going away send `keepalive`.
 */
export function cleanUp(route: ApiRoute, attempt: object, left: Left, how: Departure): void {
  const keepalive = how !== 'stays';
  const entry = entries.get(attempt) ??
    settled.get(attempt) ?? {
      route,
      left: {},
      states: new Map<Duty, State>(),
      tries: new Map<Duty, number>(),
    };
  entry.left = { ...entry.left, ...defined(left) };
  const { token, key, sessionId } = entry.left;
  // At once, before any duty: a rewrite of this attempt's cookie still waiting is never sent.
  if (token !== undefined) letGo(token);
  const owed: Duty[] = [];
  if (token !== undefined) owed.push('abandon');
  if (key !== undefined && sessionId !== undefined) owed.push('account', 'cookie');
  const fresh = owed.filter((duty) => !entry.states.has(duty));
  for (const duty of fresh) entry.states.set(duty, 'owed');
  if (!listening && typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', leaving);
    listening = true;
  }
  if (!entries.has(attempt)) {
    // Nothing new to end (a wrong password, Cancel before a grant, a cleanup already finished).
    if (fresh.length === 0) return;
    settled.delete(attempt);
    entries.set(attempt, entry);
  }
  for (const [duty, state] of entry.states) {
    if (state === 'owed' && (how === 'leaves' || ready(entry, duty)))
      send(attempt, entry, duty, keepalive);
  }
}

/** The cookie's end goes once its account's end is done or dropped; any other duty at once. */
function ready(entry: Entry, duty: Duty): boolean {
  const account = entry.states.get('account');
  return duty !== 'cookie' || account === undefined || account === 'done' || account === 'dropped';
}

/** How many attempts still have a duty not done or dropped: for the page's tests. */
export const cleanupsOwed = (): number => entries.size;

function send(attempt: object, entry: Entry, duty: Duty, keepalive: boolean): void {
  entry.states.set(duty, 'sent');
  void (async () => {
    const done = await call(entry, duty, keepalive);
    if (entries.get(attempt) !== entry) return;
    if (done) {
      entry.states.set(duty, 'done');
    } else {
      const tries = (entry.tries.get(duty) ?? 0) + 1;
      entry.tries.set(duty, tries);
      const pause = CLEANUP_TIMING.retryAfterMs[tries - 1];
      if (pause === undefined) entry.states.set(duty, 'dropped');
      else {
        entry.states.set(duty, 'owed');
        setTimeout(() => {
          if (entries.get(attempt) !== entry || entry.states.get(duty) !== 'owed') return;
          if (ready(entry, duty)) send(attempt, entry, duty, false);
        }, pause);
      }
    }
    // The account's end settled: a cookie end waiting on it goes now.
    if (duty === 'account' && entry.states.get('cookie') === 'owed' && ready(entry, 'cookie')) {
      send(attempt, entry, 'cookie', false);
    }
    const finished = [...entry.states.values()].every((one) => one === 'done' || one === 'dropped');
    if (finished) {
      entries.delete(attempt);
      settled.set(attempt, entry);
    }
  })();
}

async function call(entry: Entry, duty: Duty, keepalive: boolean): Promise<boolean> {
  const { token, key, sessionId } = entry.left;
  if (duty === 'abandon') {
    return token === undefined ? true : await abandonSignIn(entry.route, token, keepalive);
  }
  if (key === undefined || sessionId === undefined) return true;
  return duty === 'account'
    ? await endAccountSession(entry.route, { sessionId, businessKey: key }, keepalive)
    : await endNamedCookie(entry.route, sessionId, keepalive);
}

function defined(left: Left): Left {
  return {
    ...(left.token === undefined ? {} : { token: left.token }),
    ...(left.key === undefined ? {} : { key: left.key }),
    ...(left.sessionId === undefined ? {} : { sessionId: left.sessionId }),
  };
}
