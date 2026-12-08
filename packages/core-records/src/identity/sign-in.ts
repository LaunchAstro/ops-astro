// SPDX-License-Identifier: AGPL-3.0-only
//
// Sign-in finds the login's one business (#1999 PR 1, #2717; D1 to D3).
//
// The sign-in page sends an email and a password to the provider, and the
// provider's token here. Nothing in the request names a business: the server
// finds the one business the verified subject has a login in, and opens it
// only when today's admission rule, `standingOf`, admits the subject there.
//
// **The read across businesses is one narrow function behind its own role.**
// `ops.sign_in_businesses` (20261208230000) answers one array of business ids and
// nothing else, and only `ops_astro_sign_in` may run it, taken by name inside one
// transaction on the sign-in login, as the business lookup takes its role.
// SQL proves who may call it; it cannot prove the subject is the caller's, so
// this module serves only a subject the provider verifier made for this
// request (`madeByVerifier`): a copy, a spread or a hand-built one is refused.
//
// **One business, one transaction.** The admission and the key read run in
// the one business's transaction, as the application role, under its row
// security, and the session rule (`ops.session_refusal`, with its reset
// window) runs exactly as the door runs it. That transaction first holds, shared,
// the keys every ending and every command's commit take exclusively, in their
// order: the business's audit chain, the subject, the session (`holdEnding`,
// `sessionEndedHeld`). So an ending, a revoked share or a membership change is
// either committed before the admission reads (and refuses it) or waits until
// the sign-in has committed, as the door then refuses the token's next call.
// The login's businesses are asked again once it commits, so a login made in
// a second business meanwhile gets no key. No business and a refusing business
// end the half-made sign-in; two businesses are a data error, refused and
// never picked from.

import {
  advisoryLock,
  isBusinessId,
  type AdminConnection,
  type BusinessId,
  type Database,
} from '../tenancy/database.ts';
import { sessionKey, subjectKey } from './ending-keys.ts';
import { standingOf, type SecondFactorRule } from './login-resolution.ts';
import { madeByVerifier, type VerifiedSubject } from './verified-subject.ts';

/** The sign-in login's connection: the role is taken by name in each transaction. */
export type SignInLookup = Pick<AdminConnection, 'transaction'>;

/** The role the sign-in function and the provisional ending run as (20261208230000). */
export const SIGN_IN_ROLE = 'ops_astro_sign_in';

/** The provider whose tokens the API verifies; a subject from any other matches no login. */
const PROVIDER = 'supabase';

/**
 * What sign-in found for a verified subject. `none` is the wrong-password
 * answer: `end` says whether the half-made sign-in is ended (D4), and
 * `twoBusinesses` marks the data error the operator is alerted to (D3).
 */
export type SignInFound =
  | { readonly found: 'business'; readonly businessId: string; readonly key: string }
  | { readonly found: 'code'; readonly businessId: string }
  | { readonly found: 'none'; readonly end: boolean; readonly twoBusinesses: boolean }
  | { readonly found: 'unavailable' };

const REFUSED: SignInFound = { found: 'none', end: false, twoBusinesses: false };
const ENDED: SignInFound = { found: 'none', end: true, twoBusinesses: false };
const TWO: SignInFound = { found: 'none', end: true, twoBusinesses: true };
const UNAVAILABLE: SignInFound = { found: 'unavailable' };

/**
 * The one business `presented` signs in to, under `rule` (`required` for the
 * business step, `enrolling` for the code step). Stops at the first answer:
 * provenance, then the sign-in function, then the business's own admission.
 * An outage at either read is `unavailable` and ends nothing.
 */
export async function findSignInBusiness(
  lookup: SignInLookup,
  database: Database,
  presented: VerifiedSubject,
  rule: SecondFactorRule,
): Promise<SignInFound> {
  if (!madeByVerifier(presented) || presented.provider !== PROVIDER) return REFUSED;
  const { sessionId } = presented;
  if (sessionId === undefined) return REFUSED;
  let ids: readonly string[];
  try {
    ids = await businessesOf(lookup, presented);
  } catch {
    return UNAVAILABLE;
  }
  const [businessId] = ids;
  if (businessId === undefined || !isBusinessId(businessId)) return ENDED;
  if (ids.length > 1) return TWO;
  let found: SignInFound | undefined;
  try {
    for (let attempt = 0; found === undefined && attempt < ADMISSION_ATTEMPTS; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one admission after another, never two at once
      found = await admit(database, businessId, sessionId, presented, rule);
    }
    if (found === undefined) return UNAVAILABLE;
    if (found.found !== 'business' && found.found !== 'code') return found;
    // Still the one business, now the admission has committed.
    const again = await businessesOf(lookup, presented);
    if (again.length > 1) return TWO;
    if (again.length === 0 || again[0] !== businessId) return ENDED;
  } catch {
    return UNAVAILABLE;
  }
  return found;
}

/** Admissions tried before an outage is answered, each after a lock wait went stale. */
const ADMISSION_ATTEMPTS = 3;

/**
 * Longest wait for the endings' keys an admission may judge after. A
 * transaction's `now()` is its start, and the share and session rules read it:
 * an admission that waited longer starts again, so a share that lapsed during
 * the wait is judged lapsed.
 */
const STALE_AFTER_MS = 200;

/**
 * One admission in the one business: the endings' keys, shared, then
 * `standingOf` and the key. `undefined` when the keys took longer than
 * `STALE_AFTER_MS` to come, for the caller to try again.
 */
async function admit(
  database: Database,
  businessId: BusinessId,
  sessionId: string,
  presented: VerifiedSubject,
  rule: SecondFactorRule,
): Promise<SignInFound | undefined> {
  return await database.withBusiness(businessId, async (tx): Promise<SignInFound | undefined> => {
    // The endings' keys, shared, before the first read (above).
    await advisoryLock(tx, tx.businessId.toLowerCase(), 'shared');
    await advisoryLock(tx, subjectKey(presented.subject), 'shared');
    await advisoryLock(tx, sessionKey(sessionId), 'shared');
    const [waited] = await tx.query<{ readonly stale: boolean }>(
      `select clock_timestamp() - now() > make_interval(secs => $1::double precision / 1000)
              as stale`,
      [STALE_AFTER_MS],
    );
    if (waited?.stale !== false) return undefined;
    const standing = await standingOf(tx, presented, rule);
    if ('refused' in standing) {
      if (standing.code === 'AUTH_SECOND_FACTOR_REQUIRED') return { found: 'code', businessId };
      // The session rule has judged, and recorded any ending itself (D4).
      return standing.code === 'AUTH_SESSION_EXPIRED' ? REFUSED : ENDED;
    }
    // The key under the snapshot that admitted the subject: the business's own row.
    const [row] = await tx.query<{ readonly key: string }>(
      'select key from public.businesses where id = $1',
      [tx.businessId],
    );
    return row === undefined ? ENDED : { found: 'business', businessId, key: row.key };
  });
}

/** The distinct businesses the subject has a login row in, as the sign-in role. */
async function businessesOf(
  lookup: SignInLookup,
  presented: VerifiedSubject,
): Promise<readonly string[]> {
  const rows = await lookup.transaction(async (execute) => {
    await execute(`set local role ${SIGN_IN_ROLE}`);
    return await execute<{ readonly id: string }>(
      'select id::text as id from unnest(ops.sign_in_businesses($1, $2)) as id',
      [presented.provider, presented.subject],
    );
  });
  return rows.map((row) => row.id);
}

/** What ending a half-made sign-in did: whether this call wrote it, and found the login in two businesses. */
export interface ProvisionalEnding {
  readonly ended: boolean;
  readonly twoBusinesses: boolean;
}

/**
 * End the verified token's provider session in every business (0061's ending,
 * D4), as the sign-in role, under the session's ending key. `ended` only when
 * this call wrote the ending, so the provider is asked to sign it out once;
 * then whether the login is in two businesses, the data error that call alone
 * reports (D3): as the caller already found it (`seenInTwo`), or read in the
 * same transaction. An outage at either rolls both back, so a retry finds the
 * ending unwritten and reports it then.
 */
export async function endProvisionalSession(
  lookup: SignInLookup,
  presented: VerifiedSubject,
  seenInTwo = false,
): Promise<ProvisionalEnding> {
  const { sessionId } = presented;
  if (sessionId === undefined) return { ended: false, twoBusinesses: false };
  return await lookup.transaction(async (execute) => {
    await execute(`set local role ${SIGN_IN_ROLE}`);
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [sessionKey(sessionId)]);
    const rows = await execute(
      `insert into ops.ended_provider_sessions (session_id) values ($1::uuid)
       on conflict (session_id) do nothing returning session_id`,
      [sessionId],
    );
    if (rows.length === 0) return { ended: false, twoBusinesses: false };
    if (seenInTwo) return { ended: true, twoBusinesses: true };
    if (!madeByVerifier(presented) || presented.provider !== PROVIDER) {
      return { ended: true, twoBusinesses: false };
    }
    const [held] = await execute<{ readonly n: number }>(
      'select coalesce(cardinality(ops.sign_in_businesses($1, $2)), 0) as n',
      [presented.provider, presented.subject],
    );
    return { ended: true, twoBusinesses: (held?.n ?? 0) > 1 };
  });
}
