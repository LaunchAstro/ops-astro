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
-- `ops_carry_may_join` passes with `pg_catalog` alone on its path, as
-- 20261209014200 sets it, and as written before that only until that
-- migration has run (`ops.schema_migrations`; unreadable counts as run). What those
-- routines do must not change under them either, so it also refuses:
--   - an operator or routine in `public` named as one in `pg_catalog`
--     (`ops_carry_may_join` runs with `public` on its path, where an exact
--     match beats `pg_catalog`'s implicit cast);
--   - a stored `search_path` (for a role or this database) naming
--     `pg_catalog` after another schema (Realtime's `topic()` sets none);
--   - the tables the carry routines read other than ordinary tables owned by
--     the role that owns those routines.
-- It fails on the first it finds, naming the policy, relation, command and
-- roles. It changes nothing, reads the catalogue with `search_path` set to
-- `pg_catalog, pg_temp`, and puts the caller's back. Plain Postgres, with no
-- API role, passes it untouched.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  hit pg_catalog.text;
  before_014200 pg_catalog.bool := false;
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    -- Today's carry routine, with public on its path, passes only at this check's own place,
    -- before 20261209014200 takes public off it: where the ledger records that migration, or
    -- cannot be read, only the routine with pg_catalog alone does. PL/pgSQL resolves the
    -- ledger's name only on the branch that reads it.
    if exists (select 1 from pg_namespace where nspname = 'ops') then
      if has_schema_privilege('ops', 'USAGE') then
        if to_regclass('ops.schema_migrations') is not null then
          if has_table_privilege('ops.schema_migrations', 'SELECT') then
            -- the ledger names a migration by its file without .sql: the id, '_', a name
            select not exists (select 1 from ops.schema_migrations m
                                where split_part(m.version::text, '_', 1) = '20261209014200')
              into before_014200;
          end if;
        end if;
      end if;
    end if;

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
             from (select coalesce(c.relacl,
                                   acldefault(case when c.relkind = 'S' then 's'::"char"
                                                   else 'r'::"char" end, c.relowner)) as acl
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
          -- the same with pg_catalog alone on its path, as 20261209014200 sets it
          ('public.ops_carry_may_join(text)', '1402cbd87e26bc62d755a11caac2d8d4'),
          ('ops.session_refusal(text, uuid, bigint, boolean, boolean, boolean)',
           '237dd3a162c4ae7dc69d2565bf3a7abf'),
          ('ops.session_ended(uuid, text, bigint, integer)', 'ec953d2ac89334daef8ec78887523b74'),
          ('ops.login_verified_factors(text)', 'ae7dd457a011019026989a0dc52d86ba')) x(fn, sum)
       where x.sum <> '9c5cf27c1e16bb14048919d1e3248059' or before_014200
      union all
      values ('ops_live_receive', 'public.ops_live_may_receive(text)',
              '5f661d4c5796de7bcd9c0c7f747e1b13')),
    -- the tables the carry routines above read, which must stay ordinary tables owned by the
    -- role that owns those routines (a view in one's place answers as it likes)
    reads(policy, rel) as (
      select k.policy, r.rel
        from (values ('ops_carry_receive'), ('ops_carry_send')) k(policy)
        cross join (values
          ('ops', 'ended_provider_sessions'), ('ops', 'ended_subject_sessions'),
          ('ops', 'second_factor_subjects'), ('ops', 'subject_resets'),
          ('public', 'access_endings'), ('public', 'actor_logins'), ('public', 'actors'),
          ('public', 'conversation_agent_members'), ('public', 'conversations'),
          ('public', 'leases'), ('public', 'logins'), ('public', 'memberships'),
          ('public', 'model_call_carriers'), ('public', 'model_calls'),
          ('public', 'person_logins')) x(nsp, rel_name)
        cross join lateral (select array[x.nsp, x.rel_name] as rel) r),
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
                                        select 1 from defs y
                                          join sigs s on s.sig = y.fn
                                          join pg_proc f on f.oid = s.fn
                                         where y.policy = x.policy and y.fn = x.fn
                                           -- pg_get_functiondef refuses aggregates
                                           and case when f.prokind in ('f', 'p')
                                                    then md5(pg_get_functiondef(f.oid)) end = y.sum))
                                 and not exists (
                                   select 1 from reads t
                                    where t.policy = p.polname
                                      and not exists (
                                        select 1 from pg_class c2
                                          join pg_namespace n2 on n2.oid = c2.relnamespace
                                         where n2.nspname = t.rel[1] and c2.relname = t.rel[2]
                                           and c2.relkind = 'r'
                                           and c2.relowner = (select f.proowner from pg_proc f
                                                                join sigs s on s.fn = f.oid
                                                               where s.sig = 'public.ops_carry_may_join(text)')))))
      union all
      -- a routine with public on its path, or a session's path, may pick these over pg_catalog's
      select format('operator public.%s(%s, %s), named as one in pg_catalog', o.oprname,
                    coalesce(format_type(nullif(o.oprleft, 0), null), 'none'),
                    coalesce(format_type(nullif(o.oprright, 0), null), 'none'))
        from pg_operator o
       where o.oprnamespace = (select oid from pg_namespace where nspname = 'public')
         and exists (select 1 from pg_operator x
                      where x.oprnamespace = 'pg_catalog'::regnamespace and x.oprname = o.oprname)
      union all
      select format('routine public.%s(%s), named as one in pg_catalog', f.proname,
                    oidvectortypes(f.proargtypes))
        from pg_proc f
       where f.pronamespace = (select oid from pg_namespace where nspname = 'public')
         and exists (select 1 from pg_proc x
                      where x.pronamespace = 'pg_catalog'::regnamespace and x.proname = f.proname)
      union all
      -- unnamed, pg_catalog is searched first; named after another schema, it is not
      select format('search_path %s stored for %s', v.path,
                    case when g.setrole <> 0 then 'role ' || pg_get_userbyid(g.setrole)
                         else 'database ' || (select datname from pg_database where oid = g.setdatabase) end)
        from pg_db_role_setting g
        cross join lateral unnest(g.setconfig) e(config)
        cross join lateral (select substr(e.config, length('search_path=') + 1) as path) v
       where g.setdatabase in (0, (select oid from pg_database where datname = current_database()))
         and e.config like 'search_path=%'
         and array_position(regexp_split_to_array(replace(v.path, '"', ''), '\s*,\s*'), 'pg_catalog') > 1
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
