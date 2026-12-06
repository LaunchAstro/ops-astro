// SPDX-License-Identifier: AGPL-3.0-only
//
// `credential.list` (#1837): the agent credentials Settings ▸ Access lists, so
// one made earlier can be revoked there by its id (`credential.revoke`). Never
// an agent's (its `COMMAND_SURFACE` row). The door asks no one key: this read
// asks two, each business-wide, and refuses a caller holding neither, as a
// grant check refuses (S2561-2).
//
// A holder of `access:manage`, the key a revocation of another person's asks
// (`credential-write.ts`), sees every person's, holding `credential:write` or
// not. A holder of `credential:write` alone sees their own. A grant over one
// client or record is neither. That choice is a bound parameter of the one
// statement, so another person's row is never read for a caller without
// `access:manage`, and the statement is bound to the tenant query's business,
// so another business's is never read at all.
//
// Listed is every credential a revocation still ends: not revoked, and not
// past its expiry on the clock at the read (not its transaction's start). The
// secret is never stored, and its digest and the key it was derived under are
// never read.

import { checkAuthority, subjectsOf } from '../../../core-records/src/index.ts';
import type { Action, Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { CredentialListResult } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from '../commands/refusal.ts';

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

/** A caller holding neither key business-wide, in `checkAuthority`'s words. */
const HOLDS_NEITHER = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

/** A `collection:action` key as stored, split at its one colon. */
const keyOf = (key: string): { readonly collection: string; readonly action: string } => {
  const [collection = '', action = ''] = key.split(':');
  return { collection, action };
};

export async function listCredentials(
  tx: TenantQuery,
  session: Session,
): Promise<CredentialListResult | CommandRefusal> {
  const holds = async (collection: string, action: Action): Promise<boolean> =>
    (await checkAuthority(tx, subjectsOf(session), { collection, action, scope: WHOLE_BUSINESS }))
      .ok;
  const manages = await holds('access', 'manage');
  if (!manages && !(await holds('credential', 'write'))) return HOLDS_NEITHER;
  const rows = await tx.query<Row>(
    `select c.id, c.purpose, c.scope, c.issued_at, c.expires_at,
            p.id as person_id, p.display_name
       from public.agent_credentials c
       join public.people p on p.business_id = c.business_id and p.id = c.issued_by_person_id
      where c.business_id = $1 and c.revoked_at is null and c.expires_at > clock_timestamp()
        and ($2::uuid is null or c.issued_by_person_id = $2::uuid)
      order by c.issued_at desc, c.id`,
    [tx.businessId, manages ? null : session.personId],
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
