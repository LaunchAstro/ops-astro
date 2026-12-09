// SPDX-License-Identifier: AGPL-3.0-only
//
// An address held by a business, written as that business's own rows, for
// the one-login cases (#1999 D3): a pending invitation, a teammate's working
// login (a member whose address is confirmed and whose login is mapped), or a
// client's login (the same, with no membership). Each is what the lookup
// `login_address_held_elsewhere` counts; `release` ends the hold the way the
// business would: the invitation revoked, the mapping deactivated.

import { randomUUID } from 'node:crypto';
import type { Database, TenantQuery } from '../../packages/core-records/src/index.ts';

export type HoldKind = 'pending' | 'teammate' | 'client';

export interface Hold {
  readonly business: string;
  readonly personId: string;
  readonly invitationId?: string;
  readonly loginId?: string;
}

/** A confirmed address and a login mapped to the person, as an accept seats them. */
async function workingLogin(
  tx: TenantQuery,
  address: string,
  personId: string,
  by: string,
): Promise<string> {
  const loginId = randomUUID();
  await tx.query(
    `insert into person_identifiers
       (business_id, id, person_id, kind, value, observed_value, source_system, source_id,
        review_state)
     values ($1, gen_random_uuid(), $2, 'email', $3, $3, 'invitation', $4, 'confirmed')`,
    [tx.businessId, personId, address, randomUUID()],
  );
  await tx.query(
    `insert into logins (business_id, id, provider, subject) values ($1, $2, 'supabase', $3)`,
    [tx.businessId, loginId, randomUUID()],
  );
  await tx.query(
    `insert into person_logins (business_id, id, login_id, person_id, active, linked_by_actor_id)
     values ($1, gen_random_uuid(), $2, $3, true, $4)`,
    [tx.businessId, loginId, personId, by],
  );
  return loginId;
}

/** `address` held in `business` as `kind`; `by` is an actor of that business. */
export async function holdIn(
  database: Database,
  business: string,
  address: string,
  kind: HoldKind,
  by: string,
): Promise<Hold> {
  return await database.withBusiness(business, async (tx) => {
    const personId = randomUUID();
    await tx.query('insert into people (business_id, id, display_name) values ($1, $2, $3)', [
      business,
      personId,
      'Held Elsewhere',
    ]);
    if (kind === 'pending') {
      const invitationId = randomUUID();
      await tx.query(
        `insert into invitations
           (business_id, id, person_id, role_key, address, expires_at, created_by_actor_id)
         values ($1, $2, $3, 'member', $4, now() + interval '7 days', $5)`,
        [business, invitationId, personId, address, by],
      );
      return { business, personId, invitationId };
    }
    const loginId = await workingLogin(tx, address, personId, by);
    if (kind === 'teammate') {
      await tx.query(
        `insert into memberships (business_id, id, person_id, role_key, active)
         values ($1, gen_random_uuid(), $2, 'member', true)`,
        [business, personId],
      );
    }
    return { business, personId, loginId };
  });
}

/** The hold ended as its business ends it: the invitation revoked, or the login's mapping off. */
export async function release(database: Database, hold: Hold): Promise<void> {
  await database.withBusiness(hold.business, async (tx) => {
    if (hold.invitationId !== undefined) {
      await tx.query(
        `update invitations set state = 'revoked', ended_at = now(), revision = revision + 1
          where business_id = $1 and id = $2`,
        [hold.business, hold.invitationId],
      );
    }
    if (hold.loginId !== undefined) {
      await tx.query(
        `update person_logins set active = false, deactivated_at = clock_timestamp()
          where business_id = $1 and login_id = $2`,
        [hold.business, hold.loginId],
      );
    }
  });
}

/** The one refusal every way another business holds an address answers (SCOPE2718A Q2). */
export const HELD_ELSEWHERE = {
  refused: true,
  code: 'LOGIN_HELD_ELSEWHERE',
  names: ['email'],
  fixes: [
    'This address already has an Ops Astro account with another business. Use a different address for this business.',
  ],
} as const;
