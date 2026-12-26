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
// (an answer lost, a second tab, a late answer). **No renewal raises a
// cookie's assurance.** The token a step-up's trade replaced never renews
// again, even when a late answer put it back in the browser; and when the
// provider's new pair carries a newer second factor than the cookie's (a
// step-up the page has not yet traded), the pair is kept for the session and
// that cookie is handed nothing, then or after. Either way the cookie signs in
// again; nothing ends. Any other token of the session is refused and ends
// nothing: ending on it would sign out the person at work as well as whoever
// holds the copy. The browser keeps one cookie for every tab, so such a token
// is a copy kept and replayed: the refusal raises the
// `renewal-cookie-replayed` security alert, naming no one. A copied current
// cookie follows the session until it ends, as any cookie session does.
//
// **Endings win.** The renewal judges the login in the path's business as
// the door does (access ended, no membership, actor inactive, share expired,
// session ended, reset, idle), before it asks the provider and again after.
// It takes no ending key, so no ending waits for it; a token it mints while an
// ending commits is refused at every door, which asks the same session rule.
//
// **Which ending.** The idle end alone is refused `AUTH_SESSION_IDLE`, every other
// ending `AUTH_SESSION_EXPIRED`, also once the row is gone or left past its idle
// time (`renewal-endings.ts`): the page keeps the person's drafts at the idle end.
// The limit passing while the provider answers is that same idle end; a provider's
// refusal, access ended or a session ended elsewhere meanwhile is still told as itself.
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
// (`renewal-sealing.ts`). A row whose tokens do not open under it (the key was
// changed) cannot renew: refused as expired, the person signs in again. Not
// opening ends nothing itself; the row ends as any row does (idle, sign-out,
// the sweep).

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
  databaseNow,
  expired,
  inputAgo,
  expiryOf,
  raisesAssurance,
  sameSession,
  unknownLogin,
  type RenewalOptions,
  type RenewalRoute,
} from './renewal-custody.ts';
import { gone, lateRefusal } from './renewal-late-idle.ts';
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
    const { expiresAt, idleEndsAt } = renewed;
    return context.json({ ok: true, expiresAt, idleEndsAt });
  });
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
  if (held === undefined) return { refused: await gone(tx, presented) };
  if (!held.adopted || held.subjectDigest !== digestOf(presented.subject)) {
    return { refused: expired() };
  }
  // Idle 8 hours: ended for good, as idle, the provider not asked.
  if (held.idle) {
    await endRenewal(tx, sessionId, 'idle');
    return { refused: await gone(tx, presented) };
  }
  const digest = digestOf(token);
  const previous = digest === held.previousDigest;
  // A verified token of this session that is neither: a copy kept two or more renewals.
  if (digest !== held.currentDigest && !previous) return { refused: expired(), replayed: true };
  // The token a step-up's trade replaced, or one a newer second factor passed: never renewed.
  if (previous && !held.handsOver) return { refused: expired() };
  const current = sealer.open(held.accessSealed, sessionId, 'access');
  if (current === undefined) return { refused: expired() };
  // Judged as the door judges it, recording nothing: the door records the session it serves.
  const standing = await standingOf(tx, presented, 'required');
  if (isCommandRefusal(standing)) return { refused: standing };
  if (ago !== undefined) await recordInput(tx, sessionId, ago);
  if (previous) return await answer(tx, sealer, presented, current);
  if (expiryOf(current) - (await databaseNow(tx)) > ROTATE_WITHIN_SECONDS) {
    return await answer(tx, sealer, presented);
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
  if (held === undefined) return { refused: await gone(tx, presented) };
  if (!held.adopted || held.subjectDigest !== read.subjectDigest) {
    return { refused: expired() };
  }
  if (held.refreshSealed !== read.refreshSealed || held.currentDigest !== read.currentDigest) {
    const standing = await standingOf(tx, presented, 'required');
    if (isCommandRefusal(standing)) return { refused: await lateRefusal(tx, presented, standing) };
    const digest = digestOf(token);
    if (digest === held.currentDigest) return await answer(tx, sealer, presented);
    if (digest === held.previousDigest && held.handsOver) {
      const current = sealer.open(held.accessSealed, held.sessionId, 'access');
      return current === undefined
        ? { refused: expired() }
        : await answer(tx, sealer, presented, current);
    }
    return { refused: expired() };
  }
  if (minted === undefined) {
    await endRenewal(tx, held.sessionId);
    return { refused: expired() };
  }
  const after = await standingOf(tx, minted.fresh, 'required');
  if (isCommandRefusal(after)) return { refused: await lateRefusal(tx, presented, after) };
  // A pair of a newer second factor than the cookie's is the session's, never this cookie's.
  const raised = raisesAssurance(minted.fresh, presented);
  await rotate(tx, held.sessionId, minted.value, sealer, !raised);
  if (raised) return { refused: expired() };
  return await answer(tx, sealer, presented, minted.value.accessToken);
}

/** What the renewal answers: the cookie to set, when it changes, and the session's times. */
async function answer(
  tx: TenantQuery,
  sealer: RenewalSealer,
  presented: VerifiedSubject,
  cookie?: string,
): Promise<Renewed> {
  const sessionId = presented.sessionId ?? '';
  const held = await holdRenewal(tx, sessionId);
  if (held === undefined) return { refused: await gone(tx, presented) };
  const current = cookie ?? sealer.open(held.accessSealed, sessionId, 'access');
  // A kept token that does not open is refused, never answered with a made-up time.
  if (current === undefined) return { refused: expired() };
  return { cookie, expiresAt: expiryOf(current), idleEndsAt: held.idleEndsAt };
}
