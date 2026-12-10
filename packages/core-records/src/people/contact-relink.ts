// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's contact linked back (#2644): `record.link` reaches only a person
// this same client held before, locked as `lockContact` locks a live contact.
// The ended link is read through `contact_link_history`, the only way the
// application sees one (#2708).

import type { TenantQuery } from '../tenancy/database.ts';
import { PERSON_TYPE_KEY } from './person-type.ts';
import { checkLine } from './contact-values.ts';
import { NOT_A_MEMBER, lockContact, stillOutsideTheTeam } from './contact-locks.ts';
import { CONTACT_LINK, lockClient, noContact, type ContactEnd, type Refused } from './contacts.ts';

/**
 * Link a person back to this client after their link was ended: the only
 * person `record.link` reaches is one this same client held before, so a
 * person of another client is never brought in by id. That person's card must
 * still be a live person record, not in the trash. A role sent is checked
 * before anything is locked, and refused by name like any card line.
 */
export async function relinkContact(
  tx: TenantQuery,
  link: ContactEnd & { readonly role: unknown },
): Promise<Refused | { readonly ok: true; readonly changed: boolean }> {
  const role = link.role === undefined ? undefined : checkLine('role', link.role);
  if (role !== undefined && 'refused' in role) return { ok: false, refusal: role };
  const locked = await lockClient(tx, link);
  if (locked !== undefined) return locked;
  if ((await lockContact(tx, link.clientId, link.personId)) !== undefined) {
    return { ok: true, changed: false };
  }
  // The person's record, then their `people` row, locked as `lockContact` locks them, so a
  // membership committed while this waits is seen by the fresh look below, and one begun after
  // waits for this link.
  const [before] = await tx.query<{ readonly role: string | null }>(
    `select h.role from public.contact_link_history($2::uuid, $3::uuid) h
       join public.records r on r.business_id = $1 and r.id = $3::uuid and r.deleted_at is null
       join public.people p on p.business_id = $1 and p.id = $3::uuid
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        and t.key = $4
      where h.ended_at is not null and ${NOT_A_MEMBER}
      order by h.ended_at desc limit 1
      for update of r, p`,
    [tx.businessId, link.clientId, link.personId, PERSON_TYPE_KEY],
  );
  if (before === undefined || !(await stillOutsideTheTeam(tx, link.personId))) {
    return noContact();
  }
  await tx.query(
    `insert into public.live_record_links
       (business_id, id, link_type, from_record_id, to_record_id, role)
     values ($1, gen_random_uuid(), $2, $3::uuid, $4::uuid, $5)`,
    [
      tx.businessId,
      CONTACT_LINK,
      link.clientId,
      link.personId,
      role === undefined ? before.role : role.value,
    ],
  );
  return { ok: true, changed: true };
}
