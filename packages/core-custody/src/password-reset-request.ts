// SPDX-License-Identifier: AGPL-3.0-only
import {
  lockAccess,
  lockLoginFactors,
  type BusinessId,
  type Database,
} from '../../core-records/src/index.ts';
import { resetLoginsAt, resetLoginAdmitted, type ResetLogin } from './password-reset-login.ts';

/** Unknown, ambiguous, ended and factored logins all leave no request and disclose nothing. */
export async function requestPasswordReset(
  database: Database,
  businesses: readonly BusinessId[],
  email: string,
): Promise<void> {
  const found: { business: BusinessId; login: ResetLogin }[] = [];
  for (const business of [...new Set(businesses)].toSorted()) {
    // oxlint-disable-next-line no-await-in-loop -- every configured business is inspected
    const logins = await database.withBusiness(
      business,
      async (tx) => await resetLoginsAt(tx, email),
      { deadline: Date.now() + 3000 },
    );
    found.push(...logins.map((login) => ({ business, login })));
  }
  const only = found[0];
  if (only === undefined || found.length !== 1) return;
  await database.withBusiness(
    only.business,
    async (tx) => {
      await lockAccess(tx, 'shared');
      await lockLoginFactors(tx, only.login.subject);
      const current = await resetLoginsAt(tx, email);
      const login = current[0];
      if (
        current.length !== 1 ||
        login?.id !== only.login.id ||
        !(await resetLoginAdmitted(tx, login))
      )
        return;
      // One row per login bounds public input storage. A retry cannot replace a usable link.
      await tx.query(
        `insert into public.password_reset_requests (business_id, login_id, address, requested_at)
      values ($1, $2, $3, clock_timestamp())
      on conflict (business_id, login_id) do update
      set address = excluded.address, requested_at = clock_timestamp(), token_id = null, handled_at = null
      where password_reset_requests.requested_at <= clock_timestamp() - interval '30 minutes'
        and not exists (select 1 from public.password_reset_tokens t
          where t.business_id = $1 and t.login_id = $2 and t.link_id is null
            and t.spent_at is null and t.expires_at > clock_timestamp())`,
        [tx.businessId, login.id, login.address],
      );
    },
    { deadline: Date.now() + 3000 },
  );
}
