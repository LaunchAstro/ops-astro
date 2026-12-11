// SPDX-License-Identifier: AGPL-3.0-only
//
// The browser's session: a cookie the API sets, and the check every request
// carrying it passes (S0-6c, TR-SEC3-3).
//
// The browser trades its token once for a `Secure`, `HttpOnly`, `SameSite=Lax`
// cookie, one per sign-in, named from an id only that tab is given, so a tab
// reads only its own session and a late sign-out ends only the one it names. A
// tab closed without signing out never names its cookie again, so the door
// clears any other sign-in's cookie whose token has run out, and all but the
// newest few beside the tab's own (`staleSessions`).
// A cookie is ambient: a request it signs in must carry `CSRF_HEADER` (no other
// origin can without a preflight this API never answers).
//
// A sign-in the page asked to renew gets a renewable cookie instead,
// `renewableCookieNameFor`: named from its provider session, so the tokens a
// renewal mints keep the tab's name, with no `Max-Age`, so closing the browser
// drops it, and kept through its token's expiry, since the renewal reads it.

import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { SESSION_ABSOLUTE_SECONDS } from '../../../packages/core-records/src/index.ts';
import {
  CSRF_HEADER,
  PREFIX,
  SESSION_COOKIE,
  SESSION_HEADER,
} from '../../../packages/core-wire/src/index.ts';

/** The cookie as the API sets it: the person prefix only, never script-readable. */
export const SESSION_COOKIE_OPTIONS: {
  readonly path: string;
  readonly httpOnly: true;
  readonly secure: true;
  readonly sameSite: 'Lax';
} = {
  path: PREFIX.person,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
} as const;

/**
 * The cookie's `Max-Age` (C58): what is left of the session's 12-hour absolute
 * limit, `SESSION_ABSOLUTE_SECONDS`, from its first sign-in, never more than
 * the whole limit. A session with no first-sign-in time gets none of it.
 */
export function cookieMaxAge(signedInAt: number | null, now: number): number {
  const left = signedInAt === null ? 0 : signedInAt + SESSION_ABSOLUTE_SECONDS - now;
  return Math.min(SESSION_ABSOLUTE_SECONDS, Math.max(0, left));
}

/** `Authorization: Bearer <token>`, and nothing else counts as one. */
export function bearerOf(request: Context['req']): string | undefined {
  const match = /^Bearer\s+(?<token>\S+)$/iu.exec(request.header('authorization')?.trim() ?? '');
  return match?.groups?.['token'];
}

/** One sign-in's id: a digest of its token, not a credential, the same on a retry. */
export const sessionIdOf = (token: string): string =>
  createHash('sha256').update(token).digest('hex').slice(0, 32);

/** The cookie that holds one sign-in's session. */
export const cookieNameFor = (id: string): string => `${SESSION_COOKIE}-${id}`;

/** The cookie that holds one renewable sign-in's session. */
export const renewableCookieNameFor = (id: string): string => `${SESSION_COOKIE}-r-${id}`;

/**
 * A renewable sign-in's id: a digest of its provider session, which every
 * token the session mints carries, so a renewed token keeps the name. Read
 * unverified, as `expiryOf` is: it only names the cookie, and the token is
 * verified before anything is served on it. Undefined for a token naming none.
 */
export function renewableIdOf(token: string): string | undefined {
  const session = claimOf(token, 'session_id');
  return typeof session === 'string' && UUID.test(session)
    ? sessionIdOf(`session:${session.toLowerCase()}`)
    : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The session id a request names, when it is one this API could have issued. */
export function namedSession(request: Context['req']): string | undefined {
  const id = request.header(SESSION_HEADER);
  return id !== undefined && /^[0-9a-f]{32}$/u.test(id) ? id : undefined;
}

/** Every session cookie the request carries, a repeated name each time. */
function sessionCookies(request: Context['req']): (readonly [string, string])[] {
  return (request.header('cookie') ?? '')
    .split(';')
    .map((pair) => pair.trim().split('='))
    .map(([name = '', ...rest]) => [name, rest.join('=')] as const)
    .filter(([name, value]) => name.startsWith(SESSION_COOKIE) && value !== '');
}

/**
 * The named sign-in's cookie, ordinary or renewable, exactly once, holding a
 * token of that id; else none.
 */
export function namedCookieOf(
  request: Context['req'],
): { readonly token: string; readonly renewable: boolean } | undefined {
  const id = namedSession(request);
  if (id === undefined) return undefined;
  const names = new Set([cookieNameFor(id), renewableCookieNameFor(id)]);
  const held = sessionCookies(request).filter(([name]) => names.has(name));
  const [name, token] = held.length === 1 ? (held[0] ?? []) : [];
  if (name === undefined || token === undefined) return undefined;
  const renewable = name === renewableCookieNameFor(id);
  const named = renewable ? renewableIdOf(token) : sessionIdOf(token);
  return named === id ? { token, renewable } : undefined;
}

/** The named sign-in's cookie's token (`namedCookieOf`). */
export const sessionCookieOf = (request: Context['req']): string | undefined =>
  namedCookieOf(request)?.token;

/** How many other sign-ins' cookies a request keeps beside its own: the newest. */
const OTHER_SESSIONS_KEPT = 5;

/** One claim of a token, read unverified, or undefined when it carries none. */
function claimOf(token: string, claim: string): unknown {
  try {
    const payload = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
    const claims: unknown = JSON.parse(payload);
    return typeof claims === 'object' && claims !== null
      ? (claims as Record<string, unknown>)[claim]
      : undefined;
  } catch {
    return undefined;
  }
}

/** A token's `exp`, read unverified, or undefined when it carries none. */
function expiryOf(token: string): number | undefined {
  const exp = claimOf(token, 'exp');
  return typeof exp === 'number' ? exp : undefined;
}

/**
 * The cookies of other sign-ins this request carries that go with its answer:
 * each whose token's `exp` has passed, and every one beyond the
 * `OTHER_SESSIONS_KEPT` with the latest `exp`, or one more when the request
 * carries no cookie of its own (a tab whose cookie went), so that it clears no
 * live cookie a request with its own would keep. A closed tab never names its
 * cookie again, and the cookies of tabs opened faster than their tokens run
 * out would otherwise ride on every request until the headers are too large to
 * answer (431), after which no request reaches the door to clear them. A tab
 * whose cookie goes signs in again. The claim is read unverified because all it
 * decides is which of the cookies this request carries are cleared.
 */
export function staleSessions(request: Context['req'], now: number): string[] {
  const id = namedSession(request) ?? '';
  const named = new Set([cookieNameFor(id), renewableCookieNameFor(id)]);
  const held = sessionCookies(request);
  const kept = OTHER_SESSIONS_KEPT + (held.some(([name]) => named.has(name)) ? 0 : 1);
  const others = held
    .filter(([name]) => !named.has(name))
    .map(([name, token]) => [name, expiryOf(token)] as const)
    .toSorted(([, a = -Infinity], [, b = -Infinity]) => (a === b ? 0 : b - a));
  // A renewable cookie's token runs out every hour and is renewed from it: it
  // goes only past the count, the least recently renewed first.
  const lapsed = (name: string, exp: number | undefined): boolean =>
    !isRenewableName(name) && exp !== undefined && exp < now;
  const stale = others.filter(([name, exp], rank) => rank >= kept || lapsed(name, exp));
  return [...new Set(stale.map(([name]) => name))];
}

/** Whether the request carries the named sign-in's renewable cookie, so an ending clears it too. */
export const carriesRenewable = (request: Context['req'], id: string): boolean =>
  sessionCookies(request).some(([name]) => name === renewableCookieNameFor(id));

/** Whether a session cookie's name is a renewable sign-in's. */
export const isRenewableName = (name: string): boolean => name.startsWith(`${SESSION_COOKIE}-r-`);

/**
 * Any `Authorization` header or session cookie, good or not: a sign-in
 * attempt. A tab that names its sign-in tries only that sign-in's cookie, so
 * once that cookie is gone (cleared as lapsed, or past its `Max-Age`) the
 * cookies of other tabs beside it are no attempt of its own.
 */
export function presentsCredential(request: Context['req']): boolean {
  if (request.header('authorization') !== undefined) return true;
  const id = namedSession(request);
  const held = sessionCookies(request);
  if (id === undefined) return held.length > 0;
  return held.some(([name]) => name === cookieNameFor(id) || name === renewableCookieNameFor(id));
}

/** `CSRF_HEADER` present, and no `Sec-Fetch-Site` naming another site. */
export function fromOwnPages(request: Context['req']): boolean {
  const site = request.header('sec-fetch-site');
  return request.header(CSRF_HEADER) === '1' && (site === undefined || site === 'same-origin');
}

/** The credential is a cookie (no bearer) and the request fails the check. */
export function crossSiteSession(request: Context['req']): boolean {
  return (
    bearerOf(request) === undefined && sessionCookies(request).length > 0 && !fromOwnPages(request)
  );
}

/** Session cookies present, and neither a bearer nor a session the tab names. */
export function unnamedSession(request: Context['req']): boolean {
  return (
    bearerOf(request) === undefined &&
    namedSession(request) === undefined &&
    sessionCookies(request).length > 0
  );
}

/** The fix the door sends with `AUTH_SESSION_MISMATCH`. */
export const MISMATCH_FIXES: readonly string[] = [
  'This tab names no session of its own. Sign in again.',
];

/** The fix the door sends with `AUTH_CROSS_SITE`. */
export const CROSS_SITE_FIXES: readonly string[] = [
  'Send the request from this application’s own pages, which add the header it needs.',
];
