// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in steps beside the token trade (#1999 PR 1, #2717; D2 to D4).
//
// The page posts the provider's token here, as a bearer, before it trades it
// for the session cookie: `business` finds the login's one business, `factor`
// takes the second factor's code there, and `abandon` ends a half-made sign-in.
// None names a business on the way in, and none answers one before the
// subject's standing in it is proved (`findSignInBusiness`).
//
// Each is a POST from this application's own pages, read from
// `Authorization: Bearer` alone: no cookie is read and none is set, so no
// ambient credential reaches them and the cookie's path stays `/api/b/`. Every
// refusal is the one a bad credential gets at the door, `AUTH_UNKNOWN_LOGIN`,
// byte for byte, whether the login is unknown, admitted nowhere, refused by its
// business or held by two. The answers are never cached.

import type { Context, Hono } from 'hono';
import {
  EXPIRED_FIXES,
  endProvisionalSession,
  findSignInBusiness,
  type Database,
  type ProvisionalEnding,
  type SignInFound,
  type SignInLookup,
  type VerifiedSubject,
} from '../../packages/core-records/src/index.ts';
import {
  isCommandRefusal,
  refuseCommand,
  verifySecondFactor,
  type FactorProvider,
} from '../../packages/core-commands/src/index.ts';
import { SIGN_IN_PATHS } from '../../packages/core-wire/src/index.ts';
import type { SecuritySignal } from './alerts/detect.ts';
import type { Verifier } from './auth/supabase.ts';
import { bearerOf, fromOwnPages } from './auth/session.ts';
import { keepingRefresh, type RenewalOptions } from './auth/renewal-custody.ts';
import {
  CROSS_SITE,
  NO_CREDENTIAL,
  OBJECT,
  PRESENTED,
  readObject,
  refuse,
  SIGN_IN,
  unavailable,
} from './answers.ts';

/** What the sign-in steps need of the API's options. */
export interface SignInRouteOptions {
  readonly database: Database;
  readonly verify: Verifier;
  readonly signInLookup?: SignInLookup;
  readonly factors?: FactorProvider;
  readonly observe?: (signal: SecuritySignal) => void;
  /** A code step that asks to renew keeps the provider's refresh token. */
  readonly renewal?: RenewalOptions;
}

/** A sign-in the steps may go on with: its verified subject, its token and the sign-in login. */
interface Attempt {
  readonly presented: VerifiedSubject;
  readonly token: string;
  readonly lookup: SignInLookup;
}

const unknownLogin = () => refuseCommand('AUTH_UNKNOWN_LOGIN', [], [SIGN_IN]);

/** The identity refusals the code step folds into the one wrong-password answer. */
const STANDING_CODES: ReadonlySet<string> = new Set([
  'AUTH_UNKNOWN_LOGIN',
  'AUTH_NO_MEMBERSHIP',
  'AUTH_ACCESS_ENDED',
  'ACTOR_INACTIVE',
  'AUTH_SECOND_FACTOR_REQUIRED',
  'AUTH_SESSION_EXPIRED',
]);

/** The refusals the session rule gives, which end nothing more here (`findSignInBusiness`). */
const SESSION_RULE_CODES: ReadonlySet<string> = new Set([
  'AUTH_SECOND_FACTOR_REQUIRED',
  'AUTH_SESSION_EXPIRED',
]);

export function mountSignInRoutes(api: Hono, options: SignInRouteOptions): void {
  api.post(SIGN_IN_PATHS.business, async (context) => await businessStep(context, options));
  api.post(SIGN_IN_PATHS.factor, async (context) => await factorStep(context, options));
  api.post(SIGN_IN_PATHS.abandon, async (context) => await abandonStep(context, options));
}

/** `business`: the login's one business, admitted there; its key, or `code` for a factor still to give. */
async function businessStep(context: Context, options: SignInRouteOptions): Promise<Response> {
  const attempt = await attemptOf(context, options);
  if (attempt instanceof Response) return attempt;
  const found = await findSignInBusiness(
    attempt.lookup,
    options.database,
    attempt.presented,
    'required',
  );
  if (found.found === 'business') return context.json({ answer: 'business', key: found.key });
  if (found.found === 'code') return context.json({ answer: 'code' });
  return await notFound(context, options, attempt, found);
}

/** `factor`: the code act in the one business, answering the upgraded token alone. */
async function factorStep(context: Context, options: SignInRouteOptions): Promise<Response> {
  const attempt = await attemptOf(context, options);
  if (attempt instanceof Response) return attempt;
  const asked = codeAsked(await readObject(context));
  if (asked === undefined)
    return refuse(context, refuseCommand('COMMAND_BODY_INVALID', [], [OBJECT]));
  const { renewable, body } = asked;
  const { factors } = options;
  if (factors === undefined) return unavailable(context);
  const found = await findSignInBusiness(
    attempt.lookup,
    options.database,
    attempt.presented,
    'enrolling',
  );
  if (found.found !== 'business') return await notFound(context, options, attempt, found);
  // The existing act, unchanged, in the one business: its locks, code rows and audit.
  const kept = keepingRefresh(factors, {
    database: options.database,
    businessId: found.businessId,
    presented: attempt.presented,
    ...(options.renewal === undefined ? {} : { renewal: options.renewal }),
    startsRenewal: renewable,
  });
  const verified = await verifySecondFactor(
    {
      database: options.database,
      businessId: found.businessId,
      presented: attempt.presented,
      accessToken: attempt.token,
    },
    body,
    kept,
  );
  if (isCommandRefusal(verified)) {
    if (!STANDING_CODES.has(verified.code)) {
      return refuse(context, verified);
    }
    // The standing changed between the business found and the code act: nowhere to go now,
    // so the half-made sign-in ends as the business step ends it, unless the session rule judged.
    const end = !SESSION_RULE_CODES.has(verified.code);
    return await notFound(context, options, attempt, {
      found: 'none',
      end,
      twoBusinesses: false,
    });
  }
  // The upgraded token alone: no business, factor or session field leaves.
  return context.json({ accessToken: verified.accessToken });
}

/**
 * The code step's body: `renewable: true` asks it to keep the session's refresh
 * token for a renewable sign-in; the code act reads the rest as before.
 */
function codeAsked(
  read: Readonly<Record<string, unknown>> | undefined,
): { readonly renewable: boolean; readonly body: Readonly<Record<string, unknown>> } | undefined {
  if (read === undefined) return undefined;
  const { renewable, ...body } = read;
  if (renewable !== undefined && renewable !== true) return undefined;
  return { renewable: renewable === true, body };
}

/** `abandon`: the page's cleanup, ending the verified token's half-made session. */
async function abandonStep(context: Context, options: SignInRouteOptions): Promise<Response> {
  context.header('cache-control', 'private, no-store');
  if (!fromOwnPages(context.req)) return refuse(context, CROSS_SITE());
  const token = bearerOf(context.req);
  // Nothing verified is nothing to end, and the page's cleanup is never refused.
  if (token === undefined) return context.json({ ok: true });
  const presented = await options.verify(context.req);
  if (presented === 'unavailable') return unavailable(context);
  if (typeof presented !== 'object' || presented === null) return context.json({ ok: true });
  if (presented.sessionId === undefined) return context.json({ ok: true });
  const lookup = options.signInLookup;
  if (lookup === undefined) return unavailable(context);
  let ending: ProvisionalEnding;
  try {
    ending = await endProvisionalSession(lookup, presented);
  } catch {
    // Nothing claimed: the page may send it again.
    return unavailable(context);
  }
  if (ending.ended) await afterEnding(options, token, ending);
  return context.json({ ok: true });
}

/**
 * The checks every step but `abandon` makes first: from the application's own
 * pages, a sign-in login to ask, and a bearer the provider verifier verified.
 * The subject is recorded for the detector as the door records it.
 */
async function attemptOf(
  context: Context,
  options: SignInRouteOptions,
): Promise<Attempt | Response> {
  context.header('cache-control', 'private, no-store');
  if (!fromOwnPages(context.req)) return refuse(context, CROSS_SITE());
  const lookup = options.signInLookup;
  if (lookup === undefined) return unavailable(context);
  const token = bearerOf(context.req);
  if (token === undefined) {
    context.set(NO_CREDENTIAL, true);
    return refuse(context, unknownLogin());
  }
  const presented = await options.verify(context.req);
  if (presented === 'unavailable') return unavailable(context);
  if (presented === 'expired') {
    return refuse(context, refuseCommand('AUTH_SESSION_EXPIRED', [], EXPIRED_FIXES));
  }
  if (typeof presented !== 'object' || presented === null) return refuse(context, unknownLogin());
  context.set(PRESENTED, presented);
  return { presented, token, lookup };
}

/**
 * Every answer but a business or a code. An outage ends nothing. Otherwise the
 * wrong-password answer, with the half-made sign-in ended where there is
 * nowhere for it to go (D4). An ending that fails is an outage too, so the page
 * sends the step again rather than leave the session live.
 */
async function notFound(
  context: Context,
  options: SignInRouteOptions,
  attempt: Attempt,
  found: SignInFound,
): Promise<Response> {
  if (found.found === 'unavailable') return unavailable(context);
  if (found.found !== 'none') return refuse(context, unknownLogin());
  if (found.end) {
    let ending: ProvisionalEnding;
    try {
      ending = await endProvisionalSession(attempt.lookup, attempt.presented, found.twoBusinesses);
    } catch {
      return unavailable(context);
    }
    if (ending.ended) await afterEnding(options, attempt.token, ending);
  }
  return refuse(context, unknownLogin());
}

/**
 * What the call that wrote a half-made sign-in's ending does once, whichever
 * route it came by: the provider's sign-out, and a login in two businesses,
 * read in the ending's own transaction, reported to the operator by kind alone
 * (D3). A replay, or the other of two calls at once, wrote nothing and does
 * neither.
 */
async function afterEnding(
  options: SignInRouteOptions,
  token: string,
  ending: ProvisionalEnding,
): Promise<void> {
  await signOutAtProvider(options, token);
  if (ending.twoBusinesses) options.observe?.({ kind: 'login-in-two-businesses' });
}

/** The provider's local sign-out, once the local ending holds; a failure there changes nothing. */
async function signOutAtProvider(options: SignInRouteOptions, token: string): Promise<void> {
  try {
    await options.factors?.signOut(token, 'local');
  } catch {
    // The ending is already refused at every door; the provider's copy lapses with the token.
  }
}
