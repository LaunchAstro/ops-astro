-- SPDX-License-Identifier: AGPL-3.0-only
--
-- The duplicate-login check (#1999 D3, docs/local/DATA.md): every provider
-- subject with a login row in more than one business, and every address
-- confirmed on a person with an active login in more than one, each with the
-- keys of the businesses that hold it. Read only; run on the owner's
-- connection, which sees past row security. Zero rows on the code's own seed;
-- each row is fixed by hand (end the login in the business it does not belong
-- to) before the sign-in page stops asking for a business.

select 'subject' as kind, l.subject as held,
       array_agg(distinct b.key order by b.key) as keys
  from public.logins l
  join public.businesses b on b.id = l.business_id
 group by l.provider, l.subject
having count(distinct l.business_id) > 1
union all
select 'address' as kind, lower(btrim(p.value)) as held,
       array_agg(distinct b.key order by b.key) as keys
  from public.person_identifiers p
  join public.person_logins pl
    on pl.business_id = p.business_id and pl.person_id = p.person_id and pl.active
  join public.businesses b on b.id = p.business_id
 where p.kind = 'email' and p.review_state = 'confirmed'
 group by lower(btrim(p.value))
having count(distinct p.business_id) > 1
 order by 1, 2;
