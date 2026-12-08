-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2776: refuse row security policies outside `public` for API roles.
--
-- 20261209004500 lets the API roles (`anon`, `authenticated`,
-- `service_role`) keep the hosted platform's own privileges on tables outside
-- `public`, such as Realtime's `realtime.messages` and Storage's
-- `storage.objects`, which row security alone guards. A migration may write
-- `public`'s rows into such a table (an insert, or `realtime.send`) and add a
-- policy that lets an API role read them, with no privilege of its own.
--
-- This block refuses, where an API role exists:
--   - a permissive row security policy for PUBLIC, an API role or a role
--     one is a member of, on a relation outside `public`, `pg_catalog` and
--     `information_schema` that PUBLIC, an API role or a role one is a member
--     of holds any privilege on (a restrictive policy only narrows, and on a
--     relation no such role may use a policy opens nothing);
--   - Realtime's `realtime.messages` without row security, where
--     20261209004500 lets `authenticated` read and write it.
-- This repo's three Realtime policies pass, pinned as written: name,
-- command, roles and the text of their conditions as Postgres prints them
-- here, so a migration cannot widen one under the same name. A new policy is
-- one reviewed line in the list.
-- It fails on the first it finds, naming the policy, relation, command and
-- roles. It changes nothing, reads the catalogue with `search_path` set to
-- `pg_catalog, pg_temp`, and puts the caller's back. Plain Postgres, with no
-- API role, passes it untouched.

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
    with reached(role) as (
      select 0::oid
      union
      select r.oid from pg_roles r
       where exists (select 1 from unnest(api) a(x) where pg_has_role(a.x, r.oid, 'member'))),
    used(rel) as (
      select c.oid
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname not in ('public', 'pg_catalog', 'information_schema')
         and exists (
           select 1
             from (select c.relacl as acl
                   union all
                   select t.attacl from pg_attribute t
                    where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
             cross join lateral aclexplode(l.acl) g
            where g.grantee in (select role from reached))),
    pinned(name, cmd, qual, chk) as (
      values
        ('ops_carry_receive', 'r',
         '((extension = ''broadcast''::text) AND public.ops_carry_may_join(realtime.topic()))', ''),
        ('ops_carry_send', 'a', '',
         '((extension = ''broadcast''::text) AND (realtime.topic() ~~ ''carry:%:call:%''::text)'
         ' AND public.ops_carry_may_join(realtime.topic()))'),
        ('ops_live_receive', 'r',
         '((extension = ''broadcast''::text) AND public.ops_live_may_receive(realtime.topic()))', '')),
    found(h) as (
      select format('%s on %s, for %s, to %s', p.polname, c.oid::regclass,
                    case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT'
                                  when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
                    (select string_agg(case when x = 0 then 'PUBLIC' else pg_get_userbyid(x) end,
                                       ', ' order by o)
                       from unnest(p.polroles) with ordinality u(x, o)))
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
       where p.polpermissive
         and c.oid in (select rel from used)
         and exists (select 1 from unnest(p.polroles) u(x) where u.x in (select role from reached))
         and not (n.nspname = 'realtime' and c.relname = 'messages'
                  and p.polroles = array[(select oid from pg_roles where rolname = 'authenticated')]
                  and exists (select 1 from pinned k
                               where k.name = p.polname and k.cmd = p.polcmd::text
                                 and k.qual = coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                                 and k.chk = coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')))
      union all
      select format('%s without row security', c.oid::regclass)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'realtime' and c.relname = 'messages' and not c.relrowsecurity)
    select found.h into hit from found order by 1 limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a policy outside public: %', hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
