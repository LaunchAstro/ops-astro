-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2678: refuse reach into `public` that names no API role. Red head: the
-- check is not written yet.

do $$
begin
  if not exists (select 1 from pg_roles
                  where rolname in ('anon', 'authenticated', 'service_role')) then
    return;
  end if;
end;
$$;
