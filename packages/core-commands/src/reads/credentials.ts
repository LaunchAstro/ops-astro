// SPDX-License-Identifier: AGPL-3.0-only
//
// `credential.list` (#1837): the agent credentials Settings ▸ Access lists, so
// one made earlier can be revoked there by its id (`credential.revoke`). It is
// asked under `credential:write` on the business, the key that issues one,
// never an agent's (its `COMMAND_SURFACE` row).
//
// The caller sees their own. A holder of `access:manage` on the business, the
// key a revocation of another person's asks (`credential-write.ts`), sees
// every person's. That choice is a bound parameter of the one statement, so
// another person's row is never read for a caller without the key, and the
// statement is bound to the tenant query's business, so another business's
// is never read at all.
//
// Listed is every credential a revocation still ends: not revoked, and not
// past its expiry on the clock at the read (not its transaction's start). The
// secret is never stored, and its digest and the key it was derived under are
// never read.

import { checkAuthority, subjectsOf } from '../../../core-records/src/index.ts';
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { CredentialListResult } from '../../../core-wire/src/index.ts';

interface Row {
  readonly id: string;
  readonly purpose: string;
  readonly scope: readonly string[];
  readonly issued_at: Date;
  readonly expires_at: Date;
  readonly person_id: string;
  readonly display_name: string;
}

const WHOLE_BUSINESS = { kind: 'business', id: null } as const;

/** A `collection:action` key as stored, split at its one colon. */
const keyOf = (key: string): { readonly collection: string; readonly action: string } => {
  const [collection = '', action = ''] = key.split(':');
  return { collection, action };
};

export async function listCredentials(
  tx: TenantQuery,
  session: Session,
): Promise<CredentialListResult> {
  const manages = await checkAuthority(tx, subjectsOf(session), {
    collection: 'access',
    action: 'manage',
    scope: WHOLE_BUSINESS,
  });
  const rows = await tx.query<Row>(
    `select c.id, c.purpose, c.scope, c.issued_at, c.expires_at,
            p.id as person_id, p.display_name
       from public.agent_credentials c
       join public.people p on p.business_id = c.business_id and p.id = c.issued_by_person_id
      where c.business_id = $1 and c.revoked_at is null and c.expires_at > clock_timestamp()
        and ($2::uuid is null or c.issued_by_person_id = $2::uuid)
      order by c.issued_at desc, c.id`,
    [tx.businessId, manages.ok ? null : session.personId],
  );
  return {
    ok: true,
    credentials: rows.map((row) => ({
      credentialId: row.id,
      purpose: row.purpose,
      scope: row.scope.map(keyOf),
      issuedAt: row.issued_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      person: { personId: row.person_id, name: row.display_name },
    })),
  };
}
