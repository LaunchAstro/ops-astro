// SPDX-License-Identifier: AGPL-3.0-only
//
// The one fact both login paths and the attempt record start from.
//
// It lives in its own file rather than beside the person resolver because the
// attempt record is written by that resolver and describes its input: keeping
// the type where the resolver is makes the two import each other, and a cycle
// between "who is this" and "write down that we were asked" is a cycle nobody
// can read an ordering out of.

/** How strongly the provider says the caller signed in (C59). */
export type AssuranceLevel = 'aal1' | 'aal2';

export interface Assurance {
  readonly level: AssuranceLevel;
  readonly signedInAt: number | null;
  readonly factorAt: number | null;
}

export const NO_ASSURANCE: Assurance = { level: 'aal1', signedInAt: null, factorAt: null };

/**
 * The absolute limit of a session that does not renew (C58, the owner's ruling
 * of 28 September 2026): 12 hours from the first sign-in, set here and nowhere
 * else, with no idle limit. Every bearer (the command line, the operator, the
 * worker) and every cookie the page did not ask to renew is judged by it.
 * Measured from `Assurance.signedInAt` (the provider's first-factor time,
 * which a refresh carries unchanged), never from a token's `iat`, which every
 * refresh moves. `migrations/20261210145118_session_renewals.sql` carries it
 * as 43200.
 */
export const SESSION_ABSOLUTE_SECONDS: number = 12 * 60 * 60;

/**
 * The idle limit of a browser session that renews while it is used (
 * the owner's ruling of 10 December 2026): 8 hours from the latest input the
 * page reported. Reads and polls are not input. The migration carries it as
 * 28800.
 */
export const SESSION_IDLE_SECONDS: number = 8 * 60 * 60;

/**
 * The fixed end of a browser session that renews while it is used (the
 * owner's ruling of 10 December 2026): 7 days from the first sign-in
 * (`Assurance.signedInAt`), however much it is used, so a copied cookie kept
 * busy still ends. The migration carries it as 604800.
 */
export const SESSION_CAP_SECONDS: number = 7 * 24 * 60 * 60;

/** When a renewing session's 7 days end, in whole seconds; 0 with no first sign-in time. */
export function sessionCapEndsAt(signedInAt: number | null | undefined): number {
  return signedInAt === null || signedInAt === undefined ? 0 : signedInAt + SESSION_CAP_SECONDS;
}

/**
 * How far ahead of this server's clock a first sign-in time may be and still
 * be served: the sign-in provider's clock may run a little fast. Anything
 * that compares a first sign-in time with this server's clock allows for it.
 */
export const SIGN_IN_CLOCK_SKEW_SECONDS: number = 60;

/** A subject the auth provider has already verified. Never from a request body. */
export interface VerifiedSubject {
  readonly provider: string;
  readonly subject: string;
  readonly assurance?: Assurance;
  /**
   * The provider's session this token belongs to (C58), a UUID, or absent
   * when the token names none. A refresh keeps it, so ending a session here
   * ends every token it has minted and will mint.
   */
  readonly sessionId?: string;
  /**
   * The token came from a renewable cookie: its age is the session
   * rule's to judge, by the session's idle limit when the page adopted it for
   * renewal and by `SESSION_ABSOLUTE_SECONDS` otherwise. Absent, the verifier
   * judged the 12 hours itself.
   */
  readonly renewable?: true;
}

/**
 * The subjects the provider verifier made (#1999 D1), held where no other
 * module can add one: the sign-in lookup crosses businesses on a subject, so
 * it serves only an object the verifier returned for this request's bearer.
 * A copy, a spread, a deserialised or a hand-built subject is not in the set,
 * and each is frozen, so the one in the set cannot be changed after the mark.
 */
const VERIFIER_MADE = new WeakSet<VerifiedSubject>();

/** A verified subject, frozen and marked as the verifier's own. Only the verifier calls it. */
export function verifiedSubject(subject: VerifiedSubject): VerifiedSubject {
  const made = Object.freeze({
    ...subject,
    ...(subject.assurance === undefined
      ? {}
      : { assurance: Object.freeze({ ...subject.assurance }) }),
  });
  VERIFIER_MADE.add(made);
  return made;
}

/** Whether `subject` is one the verifier returned, not a copy of one. */
export const madeByVerifier = (subject: VerifiedSubject): boolean => VERIFIER_MADE.has(subject);
