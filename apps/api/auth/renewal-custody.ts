// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a renewable sign-in's refresh token comes from, apart from the
// renewal itself (`renewal.ts`): the trade that starts a renewable cookie, and
// the factor verify that keeps the kept token current. Nothing here runs unless
// the page asks: a sign-in is renewable only when its code step and its trade
// say `renewable: true`; every other keeps today's cookie, `Max-Age` and 12 hours.
//
// The refresh token never leaves the server. It is taken from the code step's
// verify, or, for a login with no second factor, from the trade's body once
// (the password grant gave it to the page, which holds it in memory for the
// sign-in alone). No answer carries one.

import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import {
  adopt,
  EXPIRED_FIXES,
  holdRenewal,
  isBusinessId,
  keepVerified,
  resolveLogin,
  sessionCapEndsAt,
  SESSION_IDLE_SECONDS,
  sessionEnded,
  type Database,
  type RenewalSealer,
  type TenantQuery,
  NO_ASSURANCE,
  type VerifiedSubject,
} from '../../../packages/core-records/src/index.ts';
import {
  isCommandRefusal,
  refuseCommand,
  type CommandRefusal,
  type FactorProvider,
  type FactorSession,
  type ProviderAnswer,
} from '../../../packages/core-commands/src/index.ts';
import { MAX_BODY_BYTES, OBJECT, readLimited, refuse, SIGN_IN } from '../answers.ts';
import { renewableCookieNameFor, renewableIdOf, SESSION_COOKIE_OPTIONS } from './session.ts';
import type { SecuritySignal } from '../alerts/detect.ts';
import type { RenewalVerifier } from './supabase.ts';

/** What the renewal needs beyond the API's options. Absent, no sign-in renews. */
export interface RenewalOptions {
  readonly verify: RenewalVerifier;
  /** The provider's refresh grant (`createGoTrueRefresh`). */
  readonly refresh: (refreshToken: string) => Promise<ProviderAnswer<FactorSession>>;
  /** Seals the kept tokens under `SESSION_RENEWAL_KEY`; with no key there are no options. */
  readonly sealer: RenewalSealer;
}

export interface RenewalRoute {
  readonly database: Database;
  readonly resolveBusiness: (key: string) => Promise<string | undefined>;
  readonly renewal?: RenewalOptions;
  /** The security detections (`alerts/detect.ts`): a replayed renewable cookie is counted. */
  readonly observe?: (signal: SecuritySignal) => void;
}

/** The renewal's own refusal: the session cannot renew, sign in again. */
export const expired = (): CommandRefusal =>
  refuseCommand('AUTH_SESSION_EXPIRED', [], EXPIRED_FIXES);
export const unknownLogin = (): CommandRefusal =>
  refuseCommand('AUTH_UNKNOWN_LOGIN', [], [SIGN_IN]);

/**
 * A minted token is the presented session's: verified, the same subject,
 * provider session and first sign-in. Its factor time may move only as the
 * session's own factors did (a step-up, a removal), which a refresh carries.
 */
export function sameSession(
  fresh: VerifiedSubject | undefined,
  presented: VerifiedSubject,
): fresh is VerifiedSubject {
  return (
    fresh !== undefined &&
    fresh.subject === presented.subject &&
    fresh.sessionId === presented.sessionId &&
    fresh.assurance?.signedInAt === presented.assurance?.signedInAt
  );
}

/**
 * Whether a minted token carries more assurance than the presented one: the
 * second factor where it had none, or a newer second-factor time. A renewal
 * never hands such a token to the presented cookie.
 */
export function raisesAssurance(fresh: VerifiedSubject, presented: VerifiedSubject): boolean {
  const was = presented.assurance ?? NO_ASSURANCE;
  const now = fresh.assurance ?? NO_ASSURANCE;
  if (now.level === 'aal2' && was.level !== 'aal2') return true;
  return now.factorAt !== null && (was.factorAt === null || now.factorAt > was.factorAt);
}

/** A token's `exp`, of a token the server verified when it kept it; 0 when it has none. */
export function expiryOf(token: string): number {
  try {
    const payload = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
    const exp: unknown = (JSON.parse(payload) as { exp?: unknown } | null)?.exp;
    return typeof exp === 'number' ? exp : 0;
  } catch {
    return 0;
  }
}

/**
 * The trade's renewal (`POST /api/session` with `renewable: true`): the bearer
 * becomes a renewable cookie's token when the person stands in the business
 * the body names and the session has a refresh token kept, or brings the
 * no-code sign-in's own. Answers what to set, or undefined for today's cookie.
 */
export async function adoptAtTrade(
  options: RenewalRoute,
  presented: VerifiedSubject,
  bearer: string,
  asked: { readonly businessKey: string; readonly refreshToken?: string },
  onlyAdopted = false,
): Promise<
  | { readonly id: string; readonly expiresAt: number; readonly idleEndsAt: number }
  | CommandRefusal
  | undefined
> {
  const sessionId = presented.sessionId;
  const id = renewableIdOf(bearer);
  const { renewal } = options;
  if (renewal === undefined || sessionId === undefined || id === undefined) return;
  const businessId = await options.resolveBusiness(asked.businessKey);
  if (businessId === undefined || !isBusinessId(businessId)) return unknownLogin();
  return await options.database.withBusiness(businessId, async (tx) => {
    const standing = await resolveLogin(tx, presented);
    if (isCommandRefusal(standing)) return standing;
    if (onlyAdopted && (await holdRenewal(tx, sessionId))?.adopted !== true) return;
    const refreshToken = onlyAdopted ? undefined : asked.refreshToken;
    const adopted = await adopt(
      tx,
      sessionId,
      presented.subject,
      bearer,
      refreshToken,
      renewal.sealer,
    );
    if (adopted === undefined) return;
    return { id, expiresAt: expiryOf(bearer), idleEndsAt: adopted.idleEndsAt };
  });
}

/**
 * The factor provider, keeping a session's refresh token current through a
 * verify (sign-in's code step, a step-up, a factor change): the provider swaps
 * the session's refresh token on every verify, so the kept one is replaced in
 * the same order as a renewal's (`holdRenewal`). Only a session already kept
 * is followed, and a new one kept only when `startsRenewal` (the code step the
 * page asked to renew); every other verify passes straight through. The
 * provider's answer goes back as it came: the route shapes what leaves.
 */
export function keepingRefresh(
  provider: FactorProvider,
  kept: {
    readonly database: Database;
    readonly businessId: string;
    readonly presented: VerifiedSubject;
    readonly renewal?: RenewalOptions;
    readonly startsRenewal: boolean;
  },
): FactorProvider {
  const { database, businessId, presented, renewal } = kept;
  const sessionId = presented.sessionId;
  if (renewal === undefined || sessionId === undefined || !isBusinessId(businessId)) {
    return provider;
  }
  return {
    ...provider,
    verify: async (accessToken, factorId, code) => {
      // The provider first, with no transaction open across its call.
      const verified = await provider.verify(accessToken, factorId, code);
      if (!verified.ok) return verified;
      const fresh = await renewal.verify(verified.value.accessToken);
      if (typeof fresh !== 'object' || !sameSession(fresh, presented)) return verified;
      await database.withBusiness(businessId, async (tx) => {
        const held = await holdRenewal(tx, sessionId);
        if (held === undefined && !kept.startsRenewal) return;
        if (await sessionEnded(tx, presented)) return;
        await keepVerified(tx, sessionId, presented.subject, verified.value, renewal.sealer);
      });
      return verified;
    },
  };
}

/**
 * The trade's body (`POST /api/session`): `{ renewable: true, businessKey,
 * refreshToken? }` asks for a renewable cookie, the refresh token only from a
 * sign-in with no code step; a malformed ask is `'invalid'`. Any body that
 * does not say `renewable` is read as today's trade read it, not at all.
 */
async function renewalAsked(
  context: Context,
): Promise<
  { readonly businessKey: string; readonly refreshToken?: string } | 'invalid' | undefined
> {
  const text = await readLimited(context.req.raw, MAX_BODY_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
  if (typeof body !== 'object' || body === null || !('renewable' in body)) return undefined;
  const { renewable, businessKey, refreshToken, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || renewable !== true) return 'invalid';
  if (typeof businessKey !== 'string' || businessKey === '' || businessKey.length > 64) {
    return 'invalid';
  }
  if (refreshToken === undefined) return { businessKey };
  return typeof refreshToken === 'string' && REFRESH_TOKEN.test(refreshToken)
    ? { businessKey, refreshToken }
    : 'invalid';
}

/** A provider refresh token as the trade takes one: 1 to 512 printable ASCII characters, so bytes. */
const REFRESH_TOKEN = /^[\u0021-\u007E]{1,512}$/u;

/**
 * The trade, when its body asks to renew: the renewable cookie set and
 * answered, a refusal, or undefined for today's cookie (nothing asked, or
 * nothing to renew with). The bearer is already verified and live.
 */
export async function renewableTrade(
  context: Context,
  options: RenewalRoute,
  presented: VerifiedSubject,
  bearer: string,
  onlyAdopted = false,
): Promise<Response | undefined> {
  const asked = await renewalAsked(context);
  if (asked === 'invalid')
    return refuse(context, refuseCommand('COMMAND_BODY_INVALID', [], [OBJECT]));
  if (asked === undefined) return undefined;
  const adopted = await adoptAtTrade(options, presented, bearer, asked, onlyAdopted);
  if (adopted === undefined) return undefined;
  if (isCommandRefusal(adopted)) return refuse(context, adopted);
  setCookie(context, renewableCookieNameFor(adopted.id), bearer, SESSION_COOKIE_OPTIONS);
  return context.json(
    {
      ok: true,
      session: adopted.id,
      renewable: true,
      expiresAt: adopted.expiresAt,
      idleEndsAt: adopted.idleEndsAt,
      capEndsAt: sessionCapEndsAt(presented.assurance?.signedInAt),
    },
    200,
  );
}

/**
 * A trade whose bearer the door's verifier found past the 12 hours from its
 * first sign-in (a step-up late in a long day). A session already adopted for
 * renewal has no such limit: its bearer, still live, trades by the idle rule
 * as any other renewable one. Any other answers undefined, and the 12 hours stand.
 */
export async function lateRenewableTrade(
  context: Context,
  options: RenewalRoute,
  bearer: string,
): Promise<Response | undefined> {
  if (options.renewal === undefined) return undefined;
  const presented = await options.renewal.verify(bearer);
  if (typeof presented !== 'object') return undefined;
  if (expiryOf(bearer) <= Math.floor(Date.now() / 1000)) return undefined;
  return await renewableTrade(context, options, presented, bearer, true);
}

/**
 * The body: `{}`, or `{ inputSecondsAgo }`, how long ago the person last gave
 * input, a whole number of seconds up to the idle limit. `null` when it is
 * anything else; `undefined` when it reports no input.
 */
export function inputAgo(body: Readonly<Record<string, unknown>>): number | undefined | null {
  const keys = Object.keys(body);
  if (keys.length === 0) return undefined;
  const ago = body['inputSecondsAgo'];
  return keys.length === 1 &&
    Number.isSafeInteger(ago) &&
    (ago as number) >= 0 &&
    (ago as number) <= SESSION_IDLE_SECONDS
    ? (ago as number)
    : null;
}

/** The database's clock, in whole seconds, read after every wait. */
export async function databaseNow(tx: TenantQuery): Promise<number> {
  const [row] = await tx.query<{ readonly now: number }>(
    'select floor(extract(epoch from clock_timestamp()))::float8 as now',
  );
  return row?.now ?? 0;
}
