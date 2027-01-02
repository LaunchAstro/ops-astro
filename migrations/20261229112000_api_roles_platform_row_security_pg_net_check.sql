-- supersedes: 20261213140919
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Judge the two tables Supabase's bundled pg_net brings, so a database that
-- has it can take a migration again.
--
-- A copy of 20261213140919's check with two tables more among its reviewed
-- exceptions and nothing else. Read that file for what it refuses.
--
-- pg_net 0.20 makes `net.http_request_queue` and `net._http_response`, owned
-- by `supabase_admin`, without row security and with every table right granted
-- to PUBLIC. Only the platform owner can take those rights back. Each table is
-- pinned by name, owner, grantor and exactly those eight rights (MAINTAIN is
-- PostgreSQL 17's), and only while it is a member of the extension pg_net owned
-- by `supabase_admin`. A right more or fewer, another grantee, owner or grantor,
-- a third table in `net`, a table made by hand under either name, or a migrator
-- that may act as the owner refuses, as before. A database without pg_net is
-- judged as before.
--
-- Neither table holds a record of ours, and an API that exposes `public` and
-- `graphql_public` alone does not reach them. The exception is meant to go once
-- the mail schedule no longer needs pg_net; that follow-up is tracked privately.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;
  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    with reviewed(schema_name, relation_name, owner_name, grantee_name, privilege) as (
      values ('vault', 'secrets', 'supabase_admin', 'service_role', 'SELECT'),
             ('vault', 'secrets', 'supabase_admin', 'service_role', 'DELETE'),
             ('realtime', 'subscription', 'supabase_realtime_admin', 'anon', 'SELECT'),
             ('realtime', 'subscription', 'supabase_realtime_admin', 'authenticated', 'SELECT'),
             ('realtime', 'subscription', 'supabase_realtime_admin', 'service_role', 'SELECT'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'SELECT'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'INSERT'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'UPDATE'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'DELETE'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'TRUNCATE'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'REFERENCES'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'TRIGGER'),
             ('net', 'http_request_queue', 'supabase_admin', 'PUBLIC', 'MAINTAIN'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'SELECT'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'INSERT'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'UPDATE'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'DELETE'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'TRUNCATE'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'REFERENCES'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'TRIGGER'),
             ('net', '_http_response', 'supabase_admin', 'PUBLIC', 'MAINTAIN')
    ), outside_tables as (
      select c.*, n.nspname
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p') and not c.relrowsecurity
         and n.nspname not in ('public', 'pg_catalog', 'information_schema')
    ), reached_acl as (
      select distinct c.oid, l.attnum, a.*
        from outside_tables c
        cross join lateral (
          select 0 as attnum, coalesce(c.relacl, acldefault('r', c.relowner)) as acl
          union all select 0, acldefault('r', c.relowner)
          union all select t.attnum, t.attacl from pg_attribute t
                     where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
        cross join lateral aclexplode(l.acl) a
       where a.grantee = 0 or exists (
         select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member'))
    ), exact_exceptions as (
      select c.oid
        from outside_tables c join reached_acl a on a.oid = c.oid
       where c.relkind = 'r'
         and not pg_has_role(current_user, c.relowner, 'member')
         and not pg_has_role(session_user, c.relowner, 'member')
         -- A table in `net` is pg_net's own only as a member of the platform's extension.
         and (c.nspname <> 'net' or exists (
           select 1 from pg_depend d join pg_extension e on e.oid = d.refobjid
            where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.objsubid = 0
              and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e'
              and e.extname = 'pg_net' and pg_get_userbyid(e.extowner) = 'supabase_admin'))
       group by c.oid, c.nspname, c.relname, c.relowner
      having count(*) = (select count(*) from reviewed r
                          where r.schema_name = c.nspname and r.relation_name = c.relname)
         and bool_and(a.attnum = 0 and not a.is_grantable and a.grantor = c.relowner
           -- A pinned grantee must not become a route for another API role.
           and not exists (select 1 from unnest(api) x
                            where x <> a.grantee and pg_has_role(x, a.grantee, 'member'))
           and exists (select 1 from reviewed r
                        where r.schema_name = c.nspname and r.relation_name = c.relname
                          and r.owner_name = pg_get_userbyid(c.relowner)
                          and r.grantee_name = case when a.grantee = 0 then 'PUBLIC'
                                                    else pg_get_userbyid(a.grantee) end
                          and r.privilege = a.privilege_type))
    )
    select format('%s %s on %s',
                  case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
                  a.privilege_type, c.oid::regclass)
      into hit
      from outside_tables c join reached_acl a on a.oid = c.oid
     where not exists (select 1 from exact_exceptions e where e.oid = c.oid)
     order by c.nspname, c.relname, a.grantee, a.privilege_type
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through an outside table with row security disabled'
        using detail = hit;
    end if;
  end if;
  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
