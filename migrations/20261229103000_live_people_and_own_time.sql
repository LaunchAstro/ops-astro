-- SPDX-License-Identifier: AGPL-3.0-only
-- #3655: the two live changes the task screens listen for and nothing sent.
-- Both topics, their admission and the receive rule are already there
-- (20261214065300; `account` is minted to its own person, `people` to staff who
-- may read the team list). Each message says THAT something changed, never what.
--
-- `ops_live_emit` sends once per topic and transaction. Its message is a row
-- written in that transaction, so nothing is heard before commit or on rollback.

-- A time entry now also tells the person whose entry it is, on their own
-- `account` topic. The active owners and admins are told as before (#3660).
-- CREATE OR REPLACE keeps the function's trigger and its revoked grants.
create or replace function public.live_timing_changed()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
declare
  reader uuid;
begin
  if to_regnamespace('realtime') is null then
    return null;
  end if;
  for reader in
    select m.person_id from public.memberships m
     where m.business_id = new.business_id and m.active
       and (m.role_key in ('owner', 'admin') or m.person_id = new.person_id)
     order by m.person_id
  loop
    perform public.ops_live_emit(
      'live:' || new.business_id::text || ':account:' || reader::text, 'changed');
  end loop;
  return null;
end;
$$;

-- The people a picker offers: a member joining, leaving or changing role, a
-- member's name, and a member's availability. It names the business alone. A
-- client's contact is on no such list, so a change to one tells nobody here.
create function public.live_people_emit()
  returns trigger
  language plpgsql
  security definer
  set search_path = pg_catalog, public
as $$
declare
  changed jsonb := case tg_op when 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  business uuid := (changed ->> 'business_id')::uuid;
  person uuid := (changed ->> case tg_table_name when 'people' then 'id' else 'person_id' end)::uuid;
begin
  if to_regnamespace('realtime') is null then
    return null;
  end if;
  if tg_table_name <> 'memberships' and not exists (
    select 1 from public.memberships m
     where m.business_id = business and m.person_id = person and m.active) then
    return null;
  end if;
  perform public.ops_live_emit('live:' || business::text || ':people', 'changed');
  return null;
end;
$$;

create trigger memberships_live_people after insert or update or delete on public.memberships
  for each row execute function public.live_people_emit();
create trigger people_live_people after update on public.people
  for each row when (old.display_name is distinct from new.display_name)
  execute function public.live_people_emit();
create trigger person_availability_live_people after insert or update on public.person_availability
  for each row execute function public.live_people_emit();

revoke all on function public.live_people_emit() from public;
-- Trigger-only, including on hosted installations.
do $$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role','ops_astro_app','ops_astro_live_receiver'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_people_emit() from %I', role_name);
    end if;
  end loop;
end;
$$;
