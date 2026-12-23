// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import type { ResetDependencies } from '../../packages/core-commands/src/commands/account-password.ts';
import type { AdminConnection, Database } from '../../packages/core-records/src/index.ts';
import { providerTime } from '../../packages/core-connectors/src/index.ts';
import { createAuthAdminClient, type AuthAdminClient } from './auth-admin-client.ts';
import { parseRecoveryScope } from './recovery-entry.ts';
import { createBusinessResolver, type ApiConfig } from './server.ts';

/** Resolve an accepted invitation's recorded provision without exposing its identifiers. */
async function provisionAccepted(
  database: Database,
  client: AuthAdminClient,
  token: string,
): Promise<void> {
  const [found] = await database.withBusiness(
    '00000000-0000-0000-0000-000000000000',
    async (tx) =>
      await tx.query<{ business_id: string | null; invitation_id: string | null }>(
        'select business_id, invitation_id from public.enrolment_token_find($1)',
        [createHash('sha256').update(token).digest('hex')],
      ),
  );
  if (
    found?.business_id === null ||
    found?.business_id === undefined ||
    found.invitation_id === null
  )
    return;
  const business = found.business_id;
  const [owed] = await database.withBusiness(
    business,
    async (tx) =>
      await tx.query<{ id: string }>(
        "select id from public.login_provisions where business_id = $1 and invitation_id = $2 and state = 'owed'",
        [business, found.invitation_id],
      ),
  );
  if (owed !== undefined) await client({ job: 'provision', business, id: owed.id });
}

/**
 * A reset's password set through the login administrator. When the provider
 * set it goes into `heard`; without it the reset refuses new sign-ins for a
 * minute (#1042).
 */
export const hostedPassword =
  (client: AuthAdminClient): NonNullable<ResetDependencies['dispatchPassword']> =>
  async (request, heard) => {
    const answer = await client({ job: 'password', ...request });
    const at = answer.ok ? providerTime(answer.at) : undefined;
    if (at !== undefined) heard.providerAt = at;
    return answer.ok && answer.value === 'done'
      ? 'set'
      : !answer.ok && answer.code === 'REFUSED'
        ? 'invalid'
        : !answer.ok && answer.code === 'PASSWORD_REFUSED'
          ? 'refused'
          : 'fault';
  };

export function hostedAuth(
  settings: Readonly<Record<string, string | undefined>>,
  database: Database,
  lookup: AdminConnection,
): Pick<ApiConfig, 'authAdmin' | 'provisionAccepted' | 'passwordSet'> {
  const setting = settings['PASSWORD_SET'] ?? '';
  if (setting !== '' && setting !== 'on') throw new Error('PASSWORD_SET must be on or unset.');
  const secret = settings['AUTH_ADMIN_SECRET'] ?? '';
  if (secret === '') {
    if (setting === 'on') throw new Error('PASSWORD_SET=on needs AUTH_ADMIN_SECRET.');
    return {};
  }
  const client = createAuthAdminClient(settings['GOTRUE_URL'] ?? '', secret);
  const result = {
    authAdmin: client,
    provisionAccepted: async (token: string) => await provisionAccepted(database, client, token),
  };
  if (setting === '') return result;
  const scope = parseRecoveryScope(settings['RECOVERY_BUSINESS_KEYS']);
  if (!scope.ok) throw new Error(scope.problem);
  const resolve = createBusinessResolver(lookup);
  return {
    ...result,
    passwordSet: {
      businesses: async () => {
        const rows = await Promise.all(scope.keys.map(resolve));
        if (rows.some((row) => row === undefined))
          throw new Error('A password-set business is unavailable.');
        return rows.filter((row): row is string => row !== undefined);
      },
      dispatchPassword: hostedPassword(client),
    },
  };
}
