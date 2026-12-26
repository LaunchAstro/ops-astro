// SPDX-License-Identifier: AGPL-3.0-only
//
// How a reset's window settles (C40, #1042): at this database's moment, or at
// the second after the provider set the password when the provider's clock
// runs ahead inside the skew. The window itself is opened, waited out and read
// in `sessions.ts`.

import type { TenantQuery } from '../tenancy/database.ts';
import { SIGN_IN_CLOCK_SKEW_SECONDS } from './verified-subject.ts';

/**
 * Whether a provider time is inside the clock skew the verifier serves, by
 * this database's clock (#1042). One outside it, or none, says nothing about
 * which sessions the old password signed in.
 */
export async function providerTimeTrusted(
  tx: TenantQuery,
  providerAt: Date | undefined,
): Promise<boolean> {
  if (providerAt === undefined) return false;
  const [row] = await tx.query<{ readonly trusted: boolean }>(
    `select $1::timestamptz between clock_timestamp() - make_interval(secs => $2)
                                and clock_timestamp() + make_interval(secs => $2) as trusted`,
    [providerAt.toISOString(), SIGN_IN_CLOCK_SKEW_SECONDS],
  );
  return row?.trusted === true;
}

/**
 * Settle the window: a sign-in from this moment is served. With `providerAt`,
 * when the provider set the password, no earlier than its next whole second,
 * unless that time is past the skew (20261223080000, #1042).
 */
export async function settleResetWindow(
  tx: TenantQuery,
  id: string,
  providerAt?: Date,
): Promise<void> {
  await tx.query(
    `update ops.subject_resets set settled_at = clock_timestamp(), provider_at = $2::timestamptz
      where id = $1::uuid and settled_at is null`,
    [id, providerAt?.toISOString() ?? null],
  );
}
