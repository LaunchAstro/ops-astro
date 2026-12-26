// SPDX-License-Identifier: AGPL-3.0-only
//
// Who may be in a team conversation (C71-D), beside `conversations.ts` (moved whole for the line cap).

import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';

/**
 * Whether every one of these people is staff here: an active membership as
 * owner, administrator or member, asked in one query. A client's person and an
 * agent are never one, so never a member.
 */
export async function allStaff(tx: TenantQuery, people: readonly string[]): Promise<boolean> {
  if (!people.every((person) => isUuid(person))) return false;
  const rows = await tx.query<{ readonly n: string }>(
    `select count(distinct person_id)::text as n from public.memberships
      where business_id = $1 and person_id = any($2::uuid[]) and active
        and role_key in ('owner', 'admin', 'member')`,
    [tx.businessId, people],
  );
  return Number(rows[0]?.n) === new Set(people).size;
}

/** Whether a person is staff here (`allStaff`, asked of one). */
export async function isStaff(tx: TenantQuery, personId: string): Promise<boolean> {
  return await allStaff(tx, [personId]);
}
