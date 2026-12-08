-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2766: refuse reach into `public` through a catalogue relation the server
-- withholds.
--
-- The race on 20261209000000 found that `pg_catalog.pg_statistic` holds
-- sampled values of every analysed column (most common values, histogram
-- bounds), whatever the grants on the table they came from. The server keeps
-- it from everyone but its owner, as it keeps `pg_authid`'s password hashes,
-- `pg_subscription`'s connection strings and `information_schema`'s user
-- mapping options. 20261209000000 refuses grants on `pg_catalog` routines, not
-- relations. A TOAST table keeps a row's larger values out of line:
-- `pg_statistic`'s keeps its larger samples, and a `public` table's keeps that
-- table's own values, which no check reads, since they sit in `pg_toast`.
--
-- This block refuses, where an API role (`anon`, `authenticated`,
-- `service_role`) exists:
--   - a privilege on a relation in `pg_catalog`, `pg_toast` or
--     `information_schema`, or on a column of one (system columns included),
--     held by an API role or a role one is a member of, by any kind of
--     membership (SET or INHERIT or neither), the relation's owner included;
--   - such a privilege held by PUBLIC where the server did not start with it:
--     its own row in `pg_init_privs` (`privtype` 'i', never one an extension
--     records, which `ALTER EXTENSION ... ADD` writes from the privileges an
--     object holds then), else the default, which gives PUBLIC nothing. The
--     server records nothing for `information_schema`, so PUBLIC is not
--     judged there;
--   - a view, materialized view or rule outside `pg_catalog` and
--     `information_schema` that reads, in its actions or its condition, a
--     relation in those schemas or `pg_toast` that PUBLIC may not read at the
--     start (in `information_schema`, now). It reads as its owner, and on a
--     hosted project the migrating role is a member of `pg_read_all_data`, so
--     it may read them all.
-- Only a superuser can make a grant there. A platform grant in place when
-- this runs is refused, never let through: the detail names the relation or
-- column, the privilege or the view, and the role, so an exemption, if one is
-- ever right, is one reviewed line. A revoke from PUBLIC is not refused. Like
-- the other reach checks it runs once, at its place in the migration order
-- (#2757 runs them again after later migrations). Code a table's owner runs
-- for others (a trigger, an index expression) may still copy what its owner
-- reads into a relation an API role may read; the grant on that relation is
-- #2700's to refuse.
--
-- Like 20261208220000 it changes nothing, reads the catalogue with
-- `search_path` set to `pg_catalog, pg_temp` and puts the caller's back when
-- it passes, and reads nothing where no API role exists (plain Postgres and
-- the self-hosted server). It fails on the first route it finds, and the
-- deploy stops with nothing applied.
--
-- `tests/tenancy/hosted-api-role-catalog-reach.test.ts` plants each route.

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
    -- every relation in pg_catalog, pg_toast or information_schema and every
    -- column of one, a TOAST table named with the relation whose values it
    -- keeps, each with its privileges and the privileges the server started
    -- it with; the server records none for information_schema, so there its
    -- privileges now stand for them, and only a role's grants are judged
    with rel as (
      select c.oid, c.relowner, format('%I.%I', n.nspname, c.relname) as name,
             coalesce((select format(', which keeps the values of %I.%I', m.nspname, o.relname)
                         from pg_class o join pg_namespace m on m.oid = o.relnamespace
                        where o.reltoastrelid = c.oid), '') as keeps,
             (case when c.relkind = 'S' then 's' else 'r' end)::"char" as kind,
             c.relacl, n.nspname = 'information_schema' as unrecorded
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('pg_catalog', 'pg_toast', 'information_schema')),
    priv(name, acl, init) as (
      select rel.name || rel.keeps, coalesce(rel.relacl, acldefault(rel.kind, rel.relowner)),
             coalesce(i.initprivs, case when rel.unrecorded then rel.relacl end,
                      acldefault(rel.kind, rel.relowner))
        from rel
        left join pg_init_privs i
          on i.objoid = rel.oid and i.classoid = 'pg_class'::regclass and i.objsubid = 0
         and i.privtype = 'i'
      union all
      select format('%s.%I%s', rel.name, t.attname, rel.keeps), t.attacl,
             coalesce(i.initprivs, case when rel.unrecorded then t.attacl end,
                      acldefault('c', rel.relowner))
        from rel
        join pg_attribute t on t.attrelid = rel.oid and t.attacl is not null
        left join pg_init_privs i
          on i.objoid = rel.oid and i.classoid = 'pg_class'::regclass and i.objsubid = t.attnum
         and i.privtype = 'i')
    select format('%s: %s to %s', p.name, a.privilege_type,
                  case when a.grantee = 0 then 'PUBLIC' else quote_ident(pg_get_userbyid(a.grantee)) end)
           || coalesce((select format(', joined by %s',
                                      string_agg(quote_ident(x.rolname), ', ' order by x.rolname))
                          from pg_roles x
                         where a.grantee <> 0 and x.oid = any (api) and x.oid <> a.grantee
                           and pg_has_role(x.oid, a.grantee, 'member')
                        having count(*) > 0), '')
      into hit
      from priv p
      cross join lateral aclexplode(p.acl) a
     where case when a.grantee = 0
                then not exists (select 1 from aclexplode(p.init) b
                                  where b.grantee = 0 and b.privilege_type = a.privilege_type)
                else exists (select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member'))
           end
     order by p.name, a.privilege_type
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a catalogue relation the server withholds'
        using detail = hit;
    end if;

    -- a view, materialized view or rule outside pg_catalog and
    -- information_schema that reads a relation there or in pg_toast which
    -- PUBLIC may not read at the start (pg_init_privs, else the default; in
    -- information_schema, which the server records nothing for, now): it
    -- reads as its owner, and on a hosted project the migrating role is a
    -- member of pg_read_all_data. The server records no dependency on its own
    -- catalogue, so the rule's stored trees, its actions and its condition
    -- (whose subqueries are checked as the owner too), name each relation it
    -- reads, as `:relid <oid>`; a name or constant written there is escaped or
    -- stored as bytes, so it can't spell one.
    select format('%I.%I reads %I.%I as %s', vn.nspname, v.relname, wn.nspname, w.relname,
                  quote_ident(pg_get_userbyid(v.relowner)))
      into hit
      from pg_rewrite r
      join pg_class v on v.oid = r.ev_class
      join pg_namespace vn on vn.oid = v.relnamespace
      cross join lateral regexp_matches(r.ev_action::text || ' ' || coalesce(r.ev_qual::text, ''),
                                        ':relid ([0-9]+)', 'g') m
      join pg_class w on w.oid = m[1]::oid
      join pg_namespace wn on wn.oid = w.relnamespace
      left join pg_init_privs i
        on i.objoid = w.oid and i.classoid = 'pg_class'::regclass and i.objsubid = 0
       and i.privtype = 'i'
     where vn.nspname not in ('pg_catalog', 'information_schema')
       and wn.nspname in ('pg_catalog', 'pg_toast', 'information_schema')
       and not exists (select 1
                         from aclexplode(coalesce(i.initprivs,
                                                  case when wn.nspname = 'information_schema'
                                                       then w.relacl end,
                                                  acldefault('r', w.relowner))) a
                        where a.grantee = 0 and a.privilege_type = 'SELECT')
     order by 1
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a view of a catalogue relation the server withholds'
        using detail = hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
