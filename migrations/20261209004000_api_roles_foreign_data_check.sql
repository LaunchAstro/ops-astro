-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2699: refuse API-role reach into `public` through foreign data. Its
-- routes come with the fix; for now it only finds the API roles.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
