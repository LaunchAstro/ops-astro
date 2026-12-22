-- SPDX-License-Identifier: AGPL-3.0-only
-- #3660, owner decision Q77: owners and admins see who is timing what now, on
-- one live list. A timer starting, stopping or changing tells each active
-- owner and admin of the business, at commit, on their own `account` topic,
-- which the API already mints to that person alone. The message carries no
-- time and no person; staff, clients and other businesses are told nothing.
-- No receive rule changes: `account:<person>` is an existing topic shape.

create function public.live_timing_changed()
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
       and m.role_key in ('owner', 'admin')
     order by m.person_id
  loop
    perform public.ops_live_emit(
      'live:' || new.business_id::text || ':account:' || reader::text, 'changed');
  end loop;
  return null;
end;
$$;

create trigger time_entries_live_timing after insert or update on public.time_entries
  for each row execute function public.live_timing_changed();

revoke all on function public.live_timing_changed() from public, ops_astro_app;
do $$ declare role_name text; begin
  foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.live_timing_changed() from %I', role_name);
    end if;
  end loop;
end $$;
