-- SPDX-License-Identifier: AGPL-3.0-only
--
-- RED HEAD PLACEHOLDER (#2682, #2683, #2684, #2685): 20261208150000's check, unchanged, until the widened check replaces it.
--
-- 20261208130000 revokes everything in `public` from `anon`, `authenticated`
-- and `service_role` and fails if one of them, or a role one is a member of,
-- is still named on a `public` object or in the migrating role's defaults.
-- An API role can also reach `public` without being named:
--   - a grant to PUBLIC on a `public` relation, or on a column of one;
--   - membership in the owner of a `public` relation or routine, of schema
--     `public` or of the database: an owner may grant itself back whatever it
--     revoked, and the owner of a schema or database may drop its tables and
--     put others in their place;
--   - being, or being a member of, a superuser;
--   - membership in a predefined role that reads, writes or maintains every
--     table (`pg_read_all_data`, `pg_write_all_data`, `pg_maintain`), or runs
--     server programs or reads or writes server files
--     (`pg_execute_server_program`, `pg_read_server_files`,
--     `pg_write_server_files`), which reach data around the grant system;
--   - the migrating role's own defaults, for every schema or for `public`,
--     granting PUBLIC new tables or sequences.
-- A `public` relation here includes every partition or inheritance child of
-- one, in any schema, and every relation any of those inherits from: a grant
-- on any of them reaches rows a `public` table shows.
--
-- The check runs again what 20261208130000 checks, over those relations, as
-- a grant naming an API role or a role one is a member of: an earlier
-- migration in the same transaction may have blinded that check by putting
-- its own `pg_has_role`, `aclexplode` or `pg_roles` ahead of the catalogue's,
-- so this block reads the catalogue with `search_path` set to `pg_catalog,
-- pg_temp` and puts the caller's back when it passes. The migrating role is
-- both the session's role and the current one, so a role set before the
-- check does not hide the session's defaults.
--
-- This migration changes nothing. It fails on the first of these it finds,
-- superusers and predefined roles first (a superuser is a member of every
-- owner), naming the route in its message and the object or role in its
-- detail, and the deploy stops with nothing applied.
--
-- Membership counts however it was granted (`pg_has_role(.., 'member')`).
-- PUBLIC's execute on a new routine is Postgres's default and each definer's
-- own migration's to revoke (`tests/tenancy/hosted-definer-grants.test.ts`),
-- so routines count through grants naming an API role and their owner only.
-- Only the migrating role's default rows are read: a hosted platform's own
-- role keeps defaults the migrating role may not withdraw. Plain Postgres and
-- the self-hosted server have no API role, and the block reads nothing there
-- (S2670-1), whatever PUBLIC holds.
--
-- `tests/tenancy/hosted-api-role-grants.test.ts` plants each route.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  rels pg_catalog.oid[];
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;

  if exists (select 1 from pg_roles
              where rolname in ('anon', 'authenticated', 'service_role')) then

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

    -- public's relations and every partition or child of one, in any
    -- schema, then every relation any of those inherits from
    with recursive pub as (
      select c.oid
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')),
    down(oid) as (
      select oid from pub
      union
      select i.inhrelid from pg_inherits i join down on down.oid = i.inhparent),
    up(oid) as (
      select oid from down
      union
      select i.inhparent from pg_inherits i join up on up.oid = i.inhrelid)
    select array_agg(oid) into rels from up;

    -- a grant naming an API role, or a role one is a member of, on one of
    -- those relations, a column of one or a public routine, but the two
    -- Realtime receive checks for authenticated; or in the migrating role's
    -- defaults
    select o.name || ' to ' || pg_get_userbyid(a.grantee) into hit
      from (select c.oid::regclass::text as name,
                   coalesce(c.relacl,
                            acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char",
                                       c.relowner)) as acl
              from pg_class c
             where c.oid = any (rels)
            union all
            select c.oid::regclass::text || '.' || quote_ident(t.attname), t.attacl
              from pg_attribute t join pg_class c on c.oid = t.attrelid
             where c.oid = any (rels) and t.attnum > 0 and not t.attisdropped
            union all
            select p.oid::regprocedure::text, coalesce(p.proacl, acldefault('f', p.proowner))
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
            union all
            select 'the defaults of ' || pg_get_userbyid(d.defaclrole), d.defaclacl
              from pg_default_acl d
             where d.defaclrole in (select oid from pg_roles
                                     where rolname in (current_user, session_user))
               and (d.defaclnamespace = 0
                    or d.defaclnamespace = (select oid from pg_namespace where nspname = 'public'))) o
      cross join lateral aclexplode(o.acl) a
     where a.grantee <> 0
       and exists (select 1 from pg_roles r
                    where r.rolname in ('anon', 'authenticated', 'service_role')
                      and pg_has_role(r.oid, a.grantee, 'member'))
       and not (pg_get_userbyid(a.grantee) = 'authenticated'
                and o.name in ('public.ops_carry_may_join(text)', 'ops_carry_may_join(text)',
                               'public.ops_live_may_receive(text)', 'ops_live_may_receive(text)'))
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a privilege naming it'
        using detail = hit;
    end if;

    -- PUBLIC, which every API role holds, on one of those relations or a
    -- column of one
    select o.name into hit
      from (select c.oid::regclass::text as name, c.relacl as acl
              from pg_class c
             where c.oid = any (rels)
            union all
            select c.oid::regclass::text || '.' || quote_ident(t.attname), t.attacl
              from pg_attribute t join pg_class c on c.oid = t.attrelid
             where c.oid = any (rels) and t.attnum > 0 and not t.attisdropped) o
      cross join lateral aclexplode(o.acl) a
     where a.grantee = 0
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a grant to PUBLIC'
        using detail = hit;
    end if;

    -- the owner of one of those relations, of a public routine, of schema
    -- public or of the database, held by an API role or a role one is a
    -- member of
    select format('%s is a member of %s, which owns %s', r.rolname, pg_get_userbyid(w.owner), w.name)
      into hit
      from (select c.relowner as owner, c.oid::regclass::text as name
              from pg_class c
             where c.oid = any (rels)
            union all
            select p.proowner, p.oid::regprocedure::text
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
            union all
            select n.nspowner, 'schema public'
              from pg_namespace n
             where n.nspname = 'public'
            union all
            select d.datdba, 'the database'
              from pg_database d
             where d.datname = current_database()) w
      join pg_roles r on r.rolname in ('anon', 'authenticated', 'service_role')
     where pg_has_role(r.oid, w.owner, 'member')
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through membership in an owner'
        using detail = hit;
    end if;

    -- the migrating role's own defaults, for every schema or for public,
    -- giving PUBLIC a new table or sequence
    select pg_get_userbyid(d.defaclrole) || ', '
           || case when d.defaclnamespace = 0 then 'every schema' else 'public' end
           || ', ' || case d.defaclobjtype when 'r' then 'tables' else 'sequences' end
      into hit
      from pg_default_acl d
      cross join lateral aclexplode(d.defaclacl) a
     where d.defaclrole in (select oid from pg_roles
                             where rolname in (current_user, session_user))
       and (d.defaclnamespace = 0
            or d.defaclnamespace = (select oid from pg_namespace where nspname = 'public'))
       and d.defaclobjtype in ('r', 'S')
       and a.grantee = 0
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through the migrating role''s defaults to PUBLIC'
        using detail = hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
