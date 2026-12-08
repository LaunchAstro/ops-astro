-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Refuse reach into `public` through a `pg_catalog` relation the server
-- withholds. Red: this block checks nothing yet.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
begin
  set local search_path = pg_catalog, pg_temp;
  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
