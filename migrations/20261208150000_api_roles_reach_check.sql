-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2678 and #2677: refuse reach into `public` that names no API role.
--
-- 20261208130000 revokes everything in `public` from `anon`, `authenticated`
-- and `service_role` and fails if one of them, or a role one is a member of,
-- is still named on a `public` object or in the migrating role's defaults.
-- An API role can also reach `public` without being named:
--   - a grant to PUBLIC on a `public` relation, on a relation one inherits
--     from in any schema, or on a column of either;
--   - membership in the owner of such a relation or of a `public` routine:
--     an owner may grant itself back whatever it revoked;
--   - being, or being a member of, a superuser;
--   - membership in a predefined role that reads, writes or maintains every
--     table (`pg_read_all_data`, `pg_write_all_data`, `pg_maintain`), or runs
--     server programs or reads or writes server files
--     (`pg_execute_server_program`, `pg_read_server_files`,
--     `pg_write_server_files`), which reach data around the grant system;
--   - the migrating role's own defaults, for every schema or for `public`,
--     granting PUBLIC new tables or sequences.
-- This migration changes nothing. It fails on the first of these it finds,
-- superusers and predefined roles first (a superuser is a member of every
-- owner), naming the route in its message and the object or role in its
-- detail, and the deploy stops with nothing applied.
--
-- Membership counts whether it is inherited or SET only (`pg_has_role(..,
-- 'member')`). PUBLIC's execute on a new routine is Postgres's default and
-- each definer's own migration's to revoke
-- (`tests/tenancy/hosted-definer-grants.test.ts`), so routines count here
-- only through their owner. Only the migrating role's default rows are read:
-- a hosted platform's own role keeps defaults the migrating role may not
-- withdraw. Plain Postgres and the self-hosted server have no API role, and
-- the block returns before reading anything (S2670-1), whatever PUBLIC holds.
--
-- `tests/tenancy/hosted-api-role-grants.test.ts` plants each route.

do $$
declare
  hit text;
begin
  if not exists (select 1 from pg_roles
                  where rolname in ('anon', 'authenticated', 'service_role')) then
    return;
  end if;

  -- a superuser: an API role that is one, or is a member of one
  select format('%s is a member of %s', r.rolname, s.rolname) into hit
    from pg_roles r join pg_roles s on s.rolsuper
   where r.rolname in ('anon', 'authenticated', 'service_role')
     and pg_has_role(r.oid, s.oid, 'member')
   limit 1;
  if hit is not null then
    raise exception 'an API role may reach public through a superuser'
      using detail = hit;
  end if;

  -- a predefined role that reaches every table, or data outside the grants
  select format('%s is a member of %s', r.rolname, p.rolname) into hit
    from pg_roles r
    join pg_roles p on p.rolname in ('pg_read_all_data', 'pg_write_all_data', 'pg_maintain',
                                     'pg_execute_server_program', 'pg_read_server_files',
                                     'pg_write_server_files')
   where r.rolname in ('anon', 'authenticated', 'service_role')
     and pg_has_role(r.oid, p.oid, 'member')
   limit 1;
  if hit is not null then
    raise exception 'an API role may reach public through a predefined role'
      using detail = hit;
  end if;

  -- PUBLIC, which every API role holds, on a public relation, a relation one
  -- inherits from in any schema, or a column of either
  with recursive rel(oid) as (
    select c.oid
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    union
    select i.inhparent from pg_inherits i join rel on rel.oid = i.inhrelid)
  select o.name into hit
    from (select c.oid::regclass::text as name, c.relacl as acl
            from pg_class c join rel on rel.oid = c.oid
          union all
          select c.oid::regclass::text || '.' || quote_ident(t.attname), t.attacl
            from pg_attribute t
            join pg_class c on c.oid = t.attrelid
            join rel on rel.oid = c.oid
           where t.attnum > 0 and not t.attisdropped) o
    cross join lateral aclexplode(o.acl) a
   where a.grantee = 0
   limit 1;
  if hit is not null then
    raise exception 'an API role may reach public through a grant to PUBLIC'
      using detail = hit;
  end if;

  -- the owner, or a role an API role is a member of that owns, a public
  -- relation, a relation one inherits from, or a public routine
  with recursive rel(oid) as (
    select c.oid
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    union
    select i.inhparent from pg_inherits i join rel on rel.oid = i.inhrelid)
  select format('%s is a member of %s, which owns %s', r.rolname, pg_get_userbyid(w.owner), w.name)
    into hit
    from (select c.relowner as owner, c.oid::regclass::text as name
            from pg_class c join rel on rel.oid = c.oid
          union all
          select p.proowner, p.oid::regprocedure::text
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public') w
    join pg_roles r on r.rolname in ('anon', 'authenticated', 'service_role')
   where pg_has_role(r.oid, w.owner, 'member')
   limit 1;
  if hit is not null then
    raise exception 'an API role may reach public through membership in an owner'
      using detail = hit;
  end if;

  -- the migrating role's own defaults, for every schema or for public, giving
  -- PUBLIC a new table or sequence
  select case when d.defaclnamespace = 0 then 'every schema' else 'public' end
         || ', ' || case d.defaclobjtype when 'r' then 'tables' else 'sequences' end
    into hit
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) a
   where d.defaclrole = (select oid from pg_roles where rolname = current_user)
     and (d.defaclnamespace = 0
          or d.defaclnamespace = (select oid from pg_namespace where nspname = 'public'))
     and d.defaclobjtype in ('r', 'S')
     and a.grantee = 0
   limit 1;
  if hit is not null then
    raise exception 'an API role may reach public through the migrating role''s defaults to PUBLIC'
      using detail = hit;
  end if;
end;
$$;
