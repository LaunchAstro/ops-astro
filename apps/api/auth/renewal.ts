// SPDX-License-Identifier: AGPL-3.0-only
//
// A browser session that renews while it is used (the owner's ruling of
// 10 December 2026): the renewal of a renewable cookie. Where its refresh token
// comes from is `renewal-custody.ts`, and its giving back at sign-out
// `renewal-give-back.ts`; nothing renews that the page did not ask to renew.
//
// **Which cookie renews.** The cookie's token must be the row's current one or
// the one before it. The current one rotates when it has under
// `ROTATE_WITHIN_SECONDS` left; the one before gets the current token back
// (an answer lost, a second tab, a late answer), with no second rotation,
// unless a step-up's trade replaced it: then it rotates at the provider, as a
// late answer may have put it back in the browser, and is never handed the
// step-up's token. Any other token of the session is refused for that request
// and ends nothing: ending on it would sign out the person at work as well as
// whoever holds the copy. The browser keeps one cookie for every tab, so a
// token two renewals old is a copy kept and replayed: the refusal raises the
// `renewal-cookie-replayed` security alert, naming no one. A copied current
// cookie follows the session until it ends, as any cookie session does.
//
// **Endings win.** The renewal judges the login in the path's business as
// the door does (access ended, no membership, actor inactive, share expired,
// session ended, reset, idle), before it asks the provider and again after.
// It takes no ending key, so no ending waits for it; a token it mints while an
// ending commits is refused at every door, which asks the same session rule.
//
// **No transaction across the provider.** The API's pool is one connection,
// so the provider is asked between two transactions. The second keeps the
// answer only when the row is as the first read it; when another tab's
// renewal or a factor verify moved it meanwhile, the answer is dropped and
// the cookie is judged against the row as it is, ending nothing. Two tabs may
// so both ask the provider; its reuse window answers the second with the
// session's live refresh token.
//
// **Sealed tokens.** The row keeps both tokens sealed under the API's key
// (`renewal-sealing.ts`). A row whose tokens do not open under this key (the
// key was changed) cannot renew: the renewal refuses it as expired and ends
// nothing, and the person signs in again.

import type { Context, Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import {
  digestOf,
  endRenewal,
  holdRenewal,
  isBusinessId,
  NO_MEMBERSHIP_FIXES,
  recordInput,
  rotate,
  SESSION_IDLE_SECONDS,
  standingOf,
  type Renewal,
  type RenewalSealer,
  type TenantQuery,
  type VerifiedSubject,
} from '../../../packages/core-records/src/index.ts';
import {
  isCommandRefusal,
  refuseCommand,
  type CommandRefusal,
  type FactorSession,
} from '../../../packages/core-commands/src/index.ts';
import { PREFIX } from '../../../packages/core-wire/src/index.ts';
import {
  CROSS_SITE,
  NO_CREDENTIAL,
  OBJECT,
  PRESENTED,
  readObject,
  refuse,
  unavailable,
} from '../answers.ts';
import {
  expired,
  expiryOf,
  sameSession,
  unknownLogin,
  type RenewalOptions,
  type RenewalRoute,
} from './renewal-custody.ts';
import {
  fromOwnPages,
  namedCookieOf,
  renewableCookieNameFor,
  renewableIdOf,
  SESSION_COOKIE_OPTIONS,
} from './session.ts';

/** The current token rotates once it has less than this left. */
export const ROTATE_WITHIN_SECONDS: number = 15 * 60;

/** The path of the renewal, on the person prefix, where the cookie is sent. */
export const RENEW_PATH: string = '/account/sessions/renew';

type Renewed =
  | { readonly refused: CommandRefusal; readonly replayed?: true }
  | { readonly rotate: Renewal }
  | {
      readonly cookie: string | undefined;
      readonly expiresAt: number;
      readonly idleEndsAt: number;
    };

/** `POST /api/b/<key>/account/sessions/renew`: the renewable cookie's next token, and input kept. */
export function mountRenewal(api: Hono, options: RenewalRoute): void {
  api.post(`${PREFIX.person}:businessKey${RENEW_PATH}`, async (context) => {
    context.header('cache-control', 'private, no-store');
    if (!fromOwnPages(context.req)) return refuse(context, CROSS_SITE());
    const { renewal } = options;
    if (renewal === undefined) return unavailable(context);
    const cookie = namedCookieOf(context.req);
    if (cookie?.renewable !== true) {
      if (cookie === undefined) (context as Context).set(NO_CREDENTIAL, true);
      return refuse(context, unknownLogin());
    }
    const presented = await renewal.verify(cookie.token);
    if (presented === 'unavailable') return unavailable(context);
    if (presented?.sessionId === undefined) return refuse(context, unknownLogin());
    (context as Context).set(PRESENTED, presented);
    const body = await readObject(context);
    const ago = body === undefined ? null : inputAgo(body);
    if (ago === null) return refuse(context, refuseCommand('COMMAND_BODY_INVALID', [], [OBJECT]));
    const businessId = await options.resolveBusiness(context.req.param('businessKey') ?? '');
    if (businessId === undefined || !isBusinessId(businessId)) {
      return refuse(context, refuseCommand('AUTH_NO_MEMBERSHIP', [], NO_MEMBERSHIP_FIXES));
    }
    const run = async (work: (tx: TenantQuery) => Promise<Renewed>): Promise<Renewed> =>
      await options.database.withBusiness(businessId, work);
    const { sealer } = renewal;
    let renewed = await run(async (tx) => await renewIn(tx, sealer, presented, cookie.token, ago));
    if ('rotate' in renewed) {
      const { rotate: read } = renewed;
      const minted = await mintFor(renewal, read, presented);
      if (minted === 'unanswered') return unavailable(context);
      if (minted === 'unopened') return refuse(context, expired());
      renewed = await run(
        async (tx) => await settleIn(tx, sealer, presented, cookie.token, read, minted),
      );
    }
    if ('rotate' in renewed) return unavailable(context);
    if ('refused' in renewed) {
      if (renewed.replayed === true) options.observe?.({ kind: 'renewal-cookie-replayed' });
      return refuse(context, renewed.refused);
    }
    if (renewed.cookie !== undefined) {
      const id = renewableIdOf(renewed.cookie) ?? '';
      setCookie(context, renewableCookieNameFor(id), renewed.cookie, SESSION_COOKIE_OPTIONS);
    }
    return context.json({ ok: true, expiresAt: renewed.expiresAt, idleEndsAt: renewed.idleEndsAt });
  });
}

/**
 * The body: `{}`, or `{ inputSecondsAgo }`, how long ago the person last gave
 * input, a whole number of seconds up to the idle limit. `null` when it is
 * anything else; `undefined` when it reports no input.
 */
function inputAgo(body: Readonly<Record<string, unknown>>): number | undefined | null {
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

/**
 * The renewal's first transaction: the cookie's token judged against the kept
 * row, the input kept, and the answer, or the row to rotate from. No
 * transaction stays open across the provider's call.
 */
async function renewIn(
  tx: TenantQuery,
  sealer: RenewalSealer,
  presented: VerifiedSubject,
  token: string,
  ago: number | undefined,
): Promise<Renewed> {
  const sessionId = presented.sessionId ?? '';
  const held = await holdRenewal(tx, sessionId);
  if (held?.adopted !== true || held.subjectDigest !== digestOf(presented.subject)) {
    return { refused: expired() };
  }
  if (held.idle) {
    await endRenewal(tx, sessionId);
    return { refused: expired() };
  }
  const digest = digestOf(token);
  const previous = digest === held.previousDigest;
  // A verified token of this session that is neither: a copy kept two or more renewals.
  if (digest !== held.currentDigest && !previous) return { refused: expired(), replayed: true };
  const current = sealer.open(held.accessSealed, sessionId, 'access');
  if (current === undefined) return { refused: expired() };
  // Judged as the door judges it, recording nothing: the door records the session it serves.
  const standing = await standingOf(tx, presented, 'required');
  if (isCommandRefusal(standing)) return { refused: standing };
  if (ago !== undefined) await recordInput(tx, sessionId, ago);
  // The token a step-up's trade replaced renews at the provider: it is never handed the step-up's.
  if (previous)
    return held.handsOver ? await answer(tx, sealer, sessionId, current) : { rotate: held };
  if (expiryOf(current) - (await clock(tx)) > ROTATE_WITHIN_SECONDS) {
    return await answer(tx, sealer, sessionId);
  }
  return { rotate: held };
}

/**
 * The provider's refresh grant for the kept token, between the renewal's two
 * transactions: the new pair when it is the presented session's, `undefined`
 * when the provider refused the token or minted another session's,
 * `'unanswered'` when there is no answer to judge, and `'unopened'` when the
 * kept token does not open under this key (the provider is not asked).
 */
async function mintFor(
  renewal: RenewalOptions,
  read: Renewal,
  presented: VerifiedSubject,
): Promise<
  | { readonly value: FactorSession; readonly fresh: VerifiedSubject }
  | undefined
  | 'unanswered'
  | 'unopened'
> {
  const kept = renewal.sealer.open(read.refreshSealed, read.sessionId, 'refresh');
  if (kept === undefined) return 'unopened';
  const minted = await renewal.refresh(kept);
  if (!minted.ok) return minted.fault === 'refused' ? undefined : 'unanswered';
  const fresh = await renewal.verify(minted.value.accessToken);
  if (fresh === 'unavailable') return 'unanswered';
  return sameSession(fresh, presented) ? { value: minted.value, fresh } : undefined;
}

/**
 * The renewal's second transaction. When the row is as the first read it, the
 * provider's answer is kept: a refusal or another session's token ends the
 * session, and a good pair is kept once the person still stands, as the door
 * will ask it. When another renewal or a factor verify moved the row
 * meanwhile, this answer is dropped and the cookie's token is judged against
 * the row as it is now; nothing ends.
 */
async function settleIn(
  tx: TenantQuery,
  sealer: RenewalSealer,
  presented: VerifiedSubject,
  token: string,
  read: Renewal,
  minted: { readonly value: FactorSession; readonly fresh: VerifiedSubject } | undefined,
): Promise<Renewed> {
  const held = await holdRenewal(tx, read.sessionId);
  if (held?.adopted !== true || held.subjectDigest !== read.subjectDigest) {
    return { refused: expired() };
  }
  if (held.refreshSealed !== read.refreshSealed || held.currentDigest !== read.currentDigest) {
    const standing = await standingOf(tx, presented, 'required');
    if (isCommandRefusal(standing)) return { refused: standing };
    const digest = digestOf(token);
    if (digest === held.currentDigest) return await answer(tx, sealer, held.sessionId);
    // A replaced token whose row moved meanwhile asks again (503): it is never handed the current one.
    if (digest === held.previousDigest) {
      if (!held.handsOver) return { rotate: held };
      const current = sealer.open(held.accessSealed, held.sessionId, 'access');
      return current === undefined
        ? { refused: expired() }
        : await answer(tx, sealer, held.sessionId, current);
    }
    return { refused: expired() };
  }
  if (minted === undefined) {
    await endRenewal(tx, held.sessionId);
    return { refused: expired() };
  }
  const after = await standingOf(tx, minted.fresh, 'required');
  if (isCommandRefusal(after)) return { refused: after };
  await rotate(tx, held.sessionId, minted.value, sealer);
  return await answer(tx, sealer, held.sessionId, minted.value.accessToken);
}

/** What the renewal answers: the cookie to set, when it changes, and the session's times. */
async function answer(
  tx: TenantQuery,
  sealer: RenewalSealer,
  sessionId: string,
  cookie?: string,
): Promise<Renewed> {
  const held = await holdRenewal(tx, sessionId);
  const kept = held === undefined ? undefined : sealer.open(held.accessSealed, sessionId, 'access');
  const current = cookie ?? kept ?? '';
  return { cookie, expiresAt: expiryOf(current), idleEndsAt: held?.idleEndsAt ?? 0 };
}

/** The database's clock, in whole seconds, read after every wait. */
async function clock(tx: TenantQuery): Promise<number> {
  const [row] = await tx.query<{ readonly now: number }>(
    'select floor(extract(epoch from clock_timestamp()))::float8 as now',
  );
  return row?.now ?? 0;
}
