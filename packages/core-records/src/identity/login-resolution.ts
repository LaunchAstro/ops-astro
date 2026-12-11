// SPDX-License-Identifier: AGPL-3.0-only
//
// Login resolution: verified subject to session, inside one transaction.
//
// The steps are the contract's (minimum contract, section 1.3). Step 1, verifying the credential
// with the auth provider, is not here: the provider question is open, and what arrives is a
// subject someone else has verified. Steps 2 to 4 are the query below. Step 5 is `withBusiness`,
// which is T1a's, and step 6 — deriving scope — is T1c's and happens in the same transaction this
// one opens, which is what makes "re-evaluated on each call" mechanical rather than a discipline.
//
// Two decisions worth seeing before the code.
//
// **The business is named, never discovered.** A caller says which business it is acting in and
// the server verifies it against the mapping. Resolving the business from the subject alone would
// mean reading `logins` across tenants, and the only way to do that under forced row security is a
// definer-rights function — a hole in the barrier, cut before anything in this part needs it. The
// contract permits the convenience; it does not require it, and the sign-in surface that wants it
// can arrive with its own proof.
//
// **A subject with no login row here is refused exactly as an unmapped one is.** Telling the two
// apart tells the caller whether that subject exists in this business, which is the same inference
// leak that makes a wrong-business read return NOT_FOUND. One refusal, one message, one shape.

import type { BusinessId, Database, TenantQuery } from '../tenancy/database.ts';
import {
  accessEnded,
  endedHere,
  noMembership,
  refuse,
  NO_MEMBERSHIP_FIXES,
  type Refusal,
} from './access-ended.ts';
import { recordAuthenticationAttempt } from './authentication-attempts.ts';
import { admitQuota, type QuotaRefusal } from './quota.ts';
import { sessionRefusal } from './session-refusal.ts';
import { sessionEndedHeld } from './sessions.ts';
import { NO_ASSURANCE, type Assurance, type VerifiedSubject } from './verified-subject.ts';

export type { VerifiedSubject } from './verified-subject.ts';
export { NO_MEMBERSHIP_FIXES };

/** What a resolved call runs as. The business is the server's value, not the caller's. */
export interface Session {
  readonly businessId: string;
  readonly loginId: string;
  readonly personId: string;
  readonly actorId: string;
  /**
   * The membership's role key, or null for an external party: a mapped person with no membership
   * whose whole standing is the record- or party-scoped grants they hold (minimum contract 8.1,
   * R4). Null rather than a word, so no role a preset names can be mistaken for one.
   */
  readonly roleKey: string | null;
  /**
   * How strongly the provider says this call signed in (C59): the level, and
   * the times of the first sign-in and of the second factor. The money
   * step-up reads it (`authority/step-up.ts`); nothing else grants on it.
   */
  readonly assurance: Assurance;
  /** Agent credential calls only (API-2): its ticked `collection:action` keys, which every
   *  grant check also asks within (`subjectsOf`); `actorId` is the agent, `personId` its person. */
  readonly credentialScope?: readonly string[];
  /** The verified token a person's session was resolved from (C58), for `sessionEndedSince`. */
  readonly presented?: VerifiedSubject;
}

/**
 * Whether a sign-in without the second factor is refused for a person who has
 * one. `required` everywhere but the factor routes themselves, which serve the
 * sign-in that has not yet given its code (C59: verifying is how it gets one).
 */
export type SecondFactorRule = 'required' | 'enrolling';

interface ResolutionRow {
  readonly login_id: string;
  /** Whether endings are kept (0056); an installation stopped before it has ended no login. */
  readonly endings_kept: boolean;
  readonly person_id: string | null;
  readonly membership_id: string | null;
  readonly role_key: string | null;
  readonly actor_id: string | null;
  /** Whether the login's factors are kept (0064); an installation stopped before it holds none. */
  readonly by_subject: boolean;
}

const INACTIVE_FIXES = ['ask an administrator of this business to reactivate this person'] as const;
export const ENDED_FIXES = ['sign in again: this session was signed out'] as const;
const SECOND_FACTOR_FIXES = [
  'enter the code from your authenticator app to finish signing in',
] as const;

// Left joins rather than four round trips, because the four facts are read under one snapshot and
// one policy evaluation. Row security scopes every table to the business the wrapper set, so no
// clause below names it; the joins still carry business_id because a join that only works because
// a policy is in place is a join that stops working the day one is not.
const RESOLUTION = `
  select l.id as login_id,
         pl.person_id,
         m.id as membership_id,
         m.role_key,
         a.id as actor_id,
         to_regclass('ops.second_factor_subjects') is not null as by_subject,
         to_regclass('public.access_endings') is not null as endings_kept
    from public.logins l
    left join public.person_logins pl
      on pl.business_id = l.business_id and pl.login_id = l.id and pl.active
    left join public.memberships m
      on m.business_id = pl.business_id and m.person_id = pl.person_id and m.active
    left join public.actors a
      on a.business_id = pl.business_id and a.person_id = pl.person_id
     and a.kind = 'person' and a.active
   where l.provider = $1 and l.subject = $2`;

/**
 * Steps 2 to 4, inside an open transaction whose business is already set.
 *
 * Order matters and is the contract's: membership before actor. A login whose access here was
 * ended (C58) is `AUTH_ACCESS_ENDED` before anything else is asked: an ending belongs to the
 * login, and a person given a login again stands only on the new one. A login with no
 * active mapping, or a mapping to a person who is no longer a member, is
 * `AUTH_NO_MEMBERSHIP` — a refusal, not an empty projection. The one mapped
 * non-member who is not refused there is an external party standing on a live
 * share and holding no business grant, whose `roleKey` is null. A person with
 * standing but no active acting identity is `ACTOR_INACTIVE`, which says more
 * only because that standing has already been established.
 */
export async function resolveLogin(
  tx: TenantQuery,
  presented: VerifiedSubject,
  rule: SecondFactorRule = 'required',
): Promise<Session | Refusal> {
  const standing = await standingOf(tx, presented, rule);
  if ('refused' in standing) return await recordRefusal(tx, presented, standing);
  await recordResolved(tx, presented, standing);
  return standing;
}

/** Steps 2 to 4 as `resolveLogin` takes them, recording nothing (`standing.ts` asks it again). */
export async function standingOf(
  tx: TenantQuery,
  presented: VerifiedSubject,
  rule: SecondFactorRule,
): Promise<Session | Refusal> {
  const rows = await tx.query<ResolutionRow>(RESOLUTION, [presented.provider, presented.subject]);
  const found = rows[0];

  if (found === undefined) return refuse('AUTH_NO_MEMBERSHIP', NO_MEMBERSHIP_FIXES);
  // An ended login stays ended (C58), whatever its person holds again through a new login, a new
  // acting identity or new grants, and however late the provider's own ending is.
  if (found.endings_kept && (await endedHere(tx, found.login_id))) return accessEnded();
  if (found.person_id === null) return await noMembership(tx, found.login_id);
  const outside = found.membership_id === null;
  const unshared = outside ? await withoutShares(tx, found, found.person_id) : undefined;
  if (unshared !== undefined) return unshared;
  if (found.actor_id === null) return refuse('ACTOR_INACTIVE', INACTIVE_FIXES);

  // A session the person has ended (C58: signed out, or ended from another
  // session or by a factor change) is over from that commit, whatever the
  // token's own expiry says. Before the factor, so an ended session is told
  // to sign in again rather than to give a code. Then, after the person is
  // known and active, and before anything is served: a sign-in that stopped
  // at the password is not yet a sign-in for a login that verified a second
  // factor, in any business (C59, LF-4). The factor is this login's: another
  // login mapped to the same person holds none of it at the provider, so is
  // never asked for its code. Both in `ops.session_refusal`, which the
  // carriage join asks too (#1531).
  const assurance = presented.assurance ?? NO_ASSURANCE;
  const refusal = await sessionRefusal(tx, presented, rule === 'required' && found.by_subject);
  if (refusal === 'AUTH_SESSION_EXPIRED') return refuse('AUTH_SESSION_EXPIRED', ENDED_FIXES);
  if (refusal === 'AUTH_SECOND_FACTOR_REQUIRED') {
    return refuse('AUTH_SECOND_FACTOR_REQUIRED', SECOND_FACTOR_FIXES);
  }

  return {
    businessId: tx.businessId,
    loginId: found.login_id,
    personId: found.person_id,
    actorId: found.actor_id,
    roleKey: found.role_key,
    assurance,
    presented,
  };
}

/**
 * Whether the person's session has ended since it was resolved (C58), asked
 * by a write after its last wait, the business's audit chain held: an ending
 * committed meanwhile is seen here, as the door would see it on the next call,
 * and one not yet committed waits for the write (`sessionEndedHeld`). An agent
 * credential's session, which no person's token resolved, has none to end.
 */
export async function sessionEndedSince(tx: TenantQuery, session: Session): Promise<boolean> {
  return session.presented !== undefined && (await sessionEndedHeld(tx, session.presented));
}

/**
 * The attempt and what it resolved to commit together with whatever the caller goes on to do. I13
 * asks for every attempt, which includes the ones that succeeded and the ones whose transaction
 * later rolled back — those roll back with it, and a recorded attempt for work that never happened
 * would be the worse trail.
 */
async function recordResolved(
  tx: TenantQuery,
  presented: VerifiedSubject,
  session: Session,
): Promise<void> {
  await recordAuthenticationAttempt(tx, {
    owner: 'person_login',
    presented,
    outcome: 'resolved',
    loginId: session.loginId,
    actorId: session.actorId,
    personId: session.personId,
  });
}

// An external party's standing, read under the same snapshot as the mapping. A live share is a
// record- or party-scoped *read* grant to the person or to their acting identity, which is what
// `shareRecord` issues and all R4 reaches. A scoped `comment` or `write` grant is not a share and
// stands for nothing here, so a row a share would never carry cannot turn a non-member into a
// session. A live *business* grant disqualifies rather than helps: it is a member's grant, and a
// person holding one without a membership is a former member whose grants outlived them, who stays
// refused here exactly as before. The per-call check in the serving transaction still decides what
// the share reaches; this only decides whether there is anyone to ask about.
const STANDING = `
  select count(*) filter (where g.scope_kind <> 'business' and g.action = 'read')::int as shares,
         count(*) filter (where g.scope_kind = 'business')::int as business
    from public.grants g
    left join public.actors a
      on a.business_id = g.business_id and a.id = g.subject_id and a.kind = 'person'
   where g.revoked_at is null
     and (g.expires_at is null or g.expires_at > statement_timestamp())
     and ((g.subject_kind = 'person' and g.subject_id = $1)
          or (g.subject_kind = 'actor' and a.person_id = $1))`;

/** An external party's refusal, or undefined: they stand on shares. Read after the resolution, the
 *  shares see grants its person was given since; so the ending is read again after them, and a
 *  login ended meanwhile is refused as ended, never standing on what came after it. */
async function withoutShares(
  tx: TenantQuery,
  found: ResolutionRow,
  personId: string,
): Promise<Refusal | undefined> {
  const shares = await standsOnShares(tx, personId);
  if (found.endings_kept && (await endedHere(tx, found.login_id))) return accessEnded();
  return shares ? undefined : refuse('AUTH_NO_MEMBERSHIP', NO_MEMBERSHIP_FIXES);
}

/** Exported so the Access preview (C32) asks the one rule sign-in asks. */
export async function standsOnShares(tx: TenantQuery, personId: string): Promise<boolean> {
  const rows = await tx.query<{ readonly shares: number; readonly business: number }>(STANDING, [
    personId,
  ]);
  const row = rows[0];
  return row !== undefined && row.shares > 0 && row.business === 0;
}

/** A refusal and its record commit together, so nobody is turned away unrecorded. */
async function recordRefusal(
  tx: TenantQuery,
  presented: VerifiedSubject,
  refusal: Refusal,
): Promise<Refusal> {
  await recordAuthenticationAttempt(tx, {
    owner: 'person_login',
    presented,
    outcome: 'refused',
    refusalCode: refusal.code,
  });
  return refusal;
}

/**
 * The whole of steps 2 to 6 for one call: open the transaction, set the
 * business inside it, resolve, and only then run the work.
 *
 * The body is not called on a refusal, so there is no path on which a caller
 * does business inside a transaction whose actor was never established. That
 * is why this exists rather than a `resolve()` a caller is trusted to check.
 */
export async function withSession<T>(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  run: (tx: TenantQuery, session: Session) => Promise<T>,
  rule: SecondFactorRule = 'required',
): Promise<T | Refusal | QuotaRefusal> {
  return await database.withBusiness(businessId, async (tx) => {
    const resolved = await resolveLogin(tx, presented, rule);
    if ('refused' in resolved) return resolved;
    // Charged only now, once the caller is admitted (`quota.ts`).
    const overQuota = await admitQuota(tx, 'person_login', presented, {
      credential: resolved.loginId,
      person: resolved.personId,
    });
    if (overQuota !== undefined) return overQuota;
    return await run(tx, resolved);
  });
}
