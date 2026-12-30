// SPDX-License-Identifier: AGPL-3.0-only
//
// The address an inbox email goes to: the person's latest confirmed one that is
// in use (#4096). A retired address belongs to nobody we may write to, however
// lately it was seen. Whom to try, the send and the release gate each ask this one
// clause, so none finds an address another would refuse.

/** The address of `person` (SQL), or null for none; `$1` is the business. */
export const inboxAddress = (person: string): string => `(select p.value
   from public.person_identifiers p
  where p.business_id = $1 and p.person_id = ${person} and p.kind = 'email'
    and p.review_state = 'confirmed' and p.retired_at is null
  order by p.last_observed_at desc, p.id limit 1)`;
