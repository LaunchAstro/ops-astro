// SPDX-License-Identifier: AGPL-3.0-only
//
// The refusal a login with no standing here gets, split out of login resolution to keep it small.

import type { TenantQuery } from '../tenancy/database.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { IdentityRefusalCode } from './refusals.ts';
import type { Session } from './login-resolution.ts';

export type Refusal = CommandRefusal<IdentityRefusalCode>;

/** Identity names nothing: which of several reasons applied is itself an inference. */
export const refuse = (code: IdentityRefusalCode, fixes: readonly string[]): Refusal =>
  refuseCommand(code, [], fixes);

export const NO_MEMBERSHIP_FIXES = [
  'ask an administrator of this business to link this login to a person',
  'check that the business named in the request is the intended one',
] as const;

const ACCESS_ENDED_FIXES = [
  'ask an administrator of this business to restore your access',
] as const;

/**
 * Whether this login's access here has been ended (C58), read by a statement of its own, so it
 * sees every ending committed before it. Endings are never removed.
 */
export async function endedHere(tx: TenantQuery, loginId: string): Promise<boolean> {
  const ended = await tx.query(
    `select 1 from public.access_endings where business_id = $1 and login_id = $2 limit 1`,
    [tx.businessId, loginId],
  );
  return ended.length > 0;
}

/** A login whose access here was ended (C58): refused, whatever its person holds now. */
export const accessEnded = (): Refusal => refuse('AUTH_ACCESS_ENDED', ACCESS_ENDED_FIXES);

/**
 * `AUTH_ACCESS_ENDED` when the session's login was ended here since it resolved, asked after the
 * last statement of a read that counts grants. Under read committed each of those statements sees
 * what committed before it began: a grant its person was given after the ending committed after
 * it, so a statement that counted one began after the ending, and this one, later still, sees it.
 * An agent credential's session (no presented token; its `loginId` is the credential's) is not
 * asked.
 */
export async function accessEndedSince(
  tx: TenantQuery,
  session: Session,
): Promise<Refusal | undefined> {
  if (session.presented === undefined) return undefined;
  return (await endedHere(tx, session.loginId)) ? accessEnded() : undefined;
}

/**
 * A login here with no standing: `AUTH_ACCESS_ENDED` when its access was ended
 * here (C58), so a client that never saw it served (a reload) still signs the
 * person out; otherwise `AUTH_NO_MEMBERSHIP`. Only this business's endings of
 * this login are read, so it says nothing the login did not already hold.
 */
export async function noMembership(tx: TenantQuery, loginId: string): Promise<Refusal> {
  return (await endedHere(tx, loginId))
    ? accessEnded()
    : refuse('AUTH_NO_MEMBERSHIP', NO_MEMBERSHIP_FIXES);
}
