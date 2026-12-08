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
--   - a permissive row security policy, whatever roles it names, on a
--     relation outside `public`, `pg_catalog` and `information_schema` that
--     PUBLIC, an API role or a role one is a member of holds any privilege on
--     (a policy for another role opens once a later grant makes an API role
--     its member; a restrictive policy only narrows, and on a relation no
--     such role may use a policy opens nothing);
--   - Realtime's `realtime.messages` without row security, where
--     20261209004500 lets `authenticated` read and write it.
-- This repo's three Realtime policies pass, pinned as written: name,
-- command, roles, the text of their conditions as Postgres prints them here,
-- the exact routines each calls, and the full definition (an md5 of
-- `pg_get_functiondef`) of every routine of this repo's each reaches, callees
-- included, so a migration cannot widen one under the same name or text. A
-- new policy, or a changed routine, is one reviewed line here.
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
    -- a routine's schema, name and argument types, printed alike under any search_path
    sigs(fn, sig) as (
      select f.oid, format('%s.%s(%s)', n.nspname, f.proname, oidvectortypes(f.proargtypes))
        from pg_proc f join pg_namespace n on n.oid = f.pronamespace),
    pinned(name, cmd, qual, chk, calls) as (
      values
        ('ops_carry_receive', 'r',
         '((extension = ''broadcast''::text) AND public.ops_carry_may_join(realtime.topic()))', '',
         array['public.ops_carry_may_join(text)', 'realtime.topic()']),
        ('ops_carry_send', 'a', '',
         '((extension = ''broadcast''::text) AND (realtime.topic() ~~ ''carry:%:call:%''::text)'
         ' AND public.ops_carry_may_join(realtime.topic()))',
         array['public.ops_carry_may_join(text)', 'realtime.topic()']),
        ('ops_live_receive', 'r',
         '((extension = ''broadcast''::text) AND public.ops_live_may_receive(realtime.topic()))', '',
         array['public.ops_live_may_receive(text)', 'realtime.topic()'])),
    -- the full definition of every routine of this repo's that a pinned policy reaches, its
    -- callees included (pg_get_functiondef under this block's search_path: body, SET, SECURITY
    -- DEFINER, volatility, language); Realtime's topic() is the platform's, pinned by name
    defs(policy, fn, sum) as (
      select k.policy, x.fn, x.sum
        from (values ('ops_carry_receive'), ('ops_carry_send')) k(policy)
        cross join (values
          ('public.ops_carry_may_join(text)', '9c5cf27c1e16bb14048919d1e3248059'),
          ('ops.session_refusal(text, uuid, bigint, boolean, boolean, boolean)',
           '237dd3a162c4ae7dc69d2565bf3a7abf'),
          ('ops.session_ended(uuid, text, bigint, integer)', 'ec953d2ac89334daef8ec78887523b74'),
          ('ops.login_verified_factors(text)', 'ae7dd457a011019026989a0dc52d86ba')) x(fn, sum)
      union all
      values ('ops_live_receive', 'public.ops_live_may_receive(text)',
              '5f661d4c5796de7bcd9c0c7f747e1b13')),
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
         and not (n.nspname = 'realtime' and c.relname = 'messages'
                  and p.polroles = array[(select oid from pg_roles where rolname = 'authenticated')]
                  and exists (select 1 from pinned k
                               where k.name = p.polname and k.cmd = p.polcmd::text
                                 and k.qual = coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                                 and k.chk = coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
                                 and k.calls = (select array_agg(distinct s.sig order by s.sig)
                                                  from pg_depend d
                                                  join sigs s on s.fn = d.refobjid
                                                 where d.classid = 'pg_policy'::regclass
                                                   and d.objid = p.oid
                                                   and d.refclassid = 'pg_proc'::regclass)
                                 and not exists (
                                   select 1 from defs x
                                    where x.policy = p.polname
                                      and not exists (
                                        select 1 from pg_proc f join sigs s on s.fn = f.oid
                                         where s.sig = x.fn
                                           -- pg_get_functiondef refuses aggregates
                                           and case when f.prokind in ('f', 'p')
                                                    then md5(pg_get_functiondef(f.oid)) end = x.sum))))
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
