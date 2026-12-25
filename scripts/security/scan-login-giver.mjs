// SPDX-License-Identifier: AGPL-3.0-only

/** The acting identity of a person who manages access here, who gives the scan login its grants. */
export async function accessManager(tx) {
  const [manager] = await tx.query(
    `select a.id from public.actors a
       join public.grants g on g.business_id = a.business_id
        and ((g.subject_kind = 'person' and g.subject_id = a.person_id)
             or (g.subject_kind = 'actor' and g.subject_id = a.id))
      where a.business_id = $1 and a.kind = 'person' and a.active
        and g.collection = 'access' and g.action = 'manage' and g.scope_kind = 'business'
        and g.parent_grant_id is null and g.revoked_at is null
        and (g.expires_at is null or g.expires_at > now())
      order by g.granted_at, a.id limit 1`,
    [tx.businessId],
  );
  return manager?.id;
}
