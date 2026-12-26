// SPDX-License-Identifier: AGPL-3.0-only
import type { Database, TenantQuery } from '../../../core-records/src/index.ts';
import {
  setLoginPassword,
  type Broker,
  type LoginPasswordSet,
  type PasswordHeard,
} from '../../../core-custody/src/index.ts';
import { whileUnended } from './account-password-steps.ts';

export type ResetDependencies =
  | { readonly broker: Broker; readonly dispatchPassword?: never }
  | {
      readonly broker?: never;
      readonly dispatchPassword: (
        request: {
          readonly business: string;
          readonly id: string;
          readonly token: string;
          readonly password: string;
        },
        /** Where a set answer leaves the provider's time (#1042), when it carries one. */
        heard: PasswordHeard,
      ) => Promise<LoginPasswordSet | 'invalid'>;
    };

/** The API never holds a provider key: dispatch through Edge or local custody. */
export async function dispatchPassword(
  database: Database,
  dependencies: ResetDependencies,
  found: { business: string; tokenId: string; subject: string },
  reset: { token: string; password: string },
  seen: { ended?: boolean; invalid?: boolean; providerAt?: Date },
  deadlineAt: number,
): Promise<LoginPasswordSet> {
  if (dependencies.dispatchPassword === undefined) {
    const admit = whileUnended(database, found.business, found.subject, seen);
    return await setLoginPassword(
      dependencies.broker,
      found.subject,
      reset.password,
      admit,
      deadlineAt,
      seen,
    );
  }
  const result = await dependencies.dispatchPassword(
    {
      business: found.business,
      id: found.tokenId,
      ...reset,
    },
    seen,
  );
  if (result === 'invalid') {
    seen.invalid = true;
    return 'fault';
  }
  return result;
}

/** A successful setup, including a recovery reset, ends first-password renewal for this login. */
export async function stampFirstPassword(tx: TenantQuery, tokenId: string): Promise<void> {
  await tx.query(
    `update public.first_password_links f set completed_at = clock_timestamp()
    from public.password_reset_tokens t where f.business_id = $1 and t.business_id = f.business_id
      and t.id = $2 and t.login_id = f.login_id and f.completed_at is null`,
    [tx.businessId, tokenId],
  );
}
