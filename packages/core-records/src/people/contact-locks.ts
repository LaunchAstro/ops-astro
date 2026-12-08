// SPDX-License-Identifier: AGPL-3.0-only
//
// One contact of one client, found and locked: the live `contact` link from
// the client's record to the person's record, and the person's record. Taken
// after the client's row lock, so the order is always client, link, person.
// A person on the team (a membership, a login or an actor) is never a contact
// this reaches, whatever links say: a card edit never renames a teammate or
// retires an address they sign in with.

import type { TenantQuery } from '../tenancy/database.ts';

/** True of a `people` row aliased `p` with no membership, login or actor in this business. */
export const NOT_A_MEMBER = `not exists (select 1 from public.memberships m
                                where m.business_id = p.business_id and m.person_id = p.id)
       and not exists (select 1 from public.person_logins pl
                        where pl.business_id = p.business_id and pl.person_id = p.id)
       and not exists (select 1 from public.actors a
                        where a.business_id = p.business_id and a.person_id = p.id)`;

export interface LockedContact {
  readonly linkId: string;
  readonly isMain: boolean;
  readonly role: string | null;
  readonly name: string;
  readonly revision: number;
  readonly data: Readonly<Record<string, unknown>>;
}

/**
 * The team check again, once the locks are held. The locking statement read
 * memberships, logins and actors from its snapshot before it waited; under
 * read committed this next statement reads them as committed now, so a
 * person who joined the team while the write waited is not reached. From
 * here on none can join: memberships, person_logins and actors each name the
 * person by foreign key, so adding one takes a key-share lock on the `people`
 * row, which waits on the update lock this write holds until it ends.
 */
export async function stillOutsideTheTeam(tx: TenantQuery, personId: string): Promise<boolean> {
  const [row] = await tx.query<{ readonly outside: boolean }>(
    `select ${NOT_A_MEMBER} as outside from public.people p
      where p.business_id = $1 and p.id = $2::uuid`,
    [tx.businessId, personId],
  );
  return row?.outside === true;
}

/** The client's live link to this person, the person's record and `people` row, locked; or undefined. */
export async function lockContact(
  tx: TenantQuery,
  clientId: string,
  personId: string,
): Promise<LockedContact | undefined> {
  const [row] = await tx.query<{
    readonly link_id: string;
    readonly is_main: boolean;
    readonly role: string | null;
    readonly name: string;
    readonly revision: string;
    readonly data: Readonly<Record<string, unknown>>;
  }>(
    `select l.id::text as link_id, l.is_main, l.role, p.display_name as name,
            r.revision::text as revision, r.data
       from public.record_links l
       join public.people p on p.business_id = l.business_id and p.id = l.to_record_id
       join public.records r on r.business_id = l.business_id and r.id = l.to_record_id
        and r.deleted_at is null
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        and t.key = 'person'
      where l.business_id = $1 and l.link_type = 'contact' and l.from_record_id = $2::uuid
        and l.to_record_id = $3::uuid and l.ended_at is null and ${NOT_A_MEMBER}
      for update of l, r, p`,
    [tx.businessId, clientId, personId],
  );
  if (row === undefined || !(await stillOutsideTheTeam(tx, personId))) return undefined;
  return {
    linkId: row.link_id,
    isMain: row.is_main,
    role: row.role,
    name: row.name,
    revision: Number(row.revision),
    data: row.data,
  };
}

/**
 * Whether the person is this client's contact (or, with `ended`, ever was), read
 * without a lock: the door's question before any handler, asked again under
 * the locks by the write itself. A teammate never is.
 */
export async function isContactOf(
  tx: TenantQuery,
  clientId: string,
  personId: string,
  ended: boolean,
): Promise<boolean> {
  const rows = await tx.query(
    `select 1 from public.record_links l
       -- reads ended links on purpose: with ended, whether the person ever was this client's contact
       join public.people p on p.business_id = l.business_id and p.id = l.to_record_id
      where l.business_id = $1 and l.link_type = 'contact' and l.from_record_id = $2::uuid
        and l.to_record_id = $3::uuid and (l.ended_at is null or $4) and ${NOT_A_MEMBER}
      limit 1`,
    [tx.businessId, clientId, personId, ended],
  );
  return rows.length > 0;
}
