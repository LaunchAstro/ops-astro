-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- 20261210013841 record links are read through a live view (#2708).
--
-- A protected records-engine change (domain model): merged only on the domain
-- model's green conformance proof and Nathan's acceptance.
--
-- A contact link can end (20261208090000), and an ended link is history: a
-- read that forgets `ended_at is null` shows a removed contact as a contact.
-- Until now a test read the product's source to find such a read, and could
-- not follow every way code assembles SQL. Here the database holds the rule:
--
--   * `public.live_record_links`: the links that have not ended, every
--     column. The application reads, inserts and deletes links only through
--     it. It is a plain view of one table, so Postgres writes it in place: an
--     insert or delete through it lands on `record_links`, under its
--     triggers, checks and row security, and can only meet a live link. It is
--     checked locally: a row written through it must stay in it, so no insert
--     makes or answers an ended link. The application holds no UPDATE on it,
--     so no upsert through it can read the row it meets; its updates go
--     through the definers below.
--   * `public.contact_link_lock(client_id, person_id)`: locks the client's
--     live link to that person and answers its id and main mark.
--   * `public.contact_link_set_main(client_id, link_id)`: clears the client's
--     main contact and, given a link, marks that live link main. Given a link
--     that is no live contact link of that client, it changes nothing: it
--     locks the target first and clears only when the target is there.
--   * `public.contact_link_set_role(link_id, role)`: sets a live contact
--     link's role.
--   * `public.end_contact_link(link_id, actor_id)`: ends one live contact
--     link in the caller's business, naming who ended it. The one way the
--     application ends a link, since the view takes no ended row.
--   * `public.contact_link_history(client_id, person_id)`: every contact link
--     between that client and that person in the caller's business, ended
--     ones included. The only way the application sees an ended link.
--   * `public.delete_record_links(record_ids)`: deletes every link, ended ones
--     included, with either end among those records in the caller's business,
--     and answers how many. A record is deleted only after its links (trash,
--     and a person's erasure by the privacy runbook), and an ended contact
--     link of an erased person goes with them.
--   * The application role holds nothing on `record_links` itself.
--
-- The view runs with its owner's rights, not its caller's (security_invoker
-- off): a view that checked the caller's rights would need the caller to read
-- `record_links`, which is what this takes away. Its owner, and the history
-- function's, is `ops_astro_link_path`: NOLOGIN, under row security (never
-- BYPASSRLS), no member and no membership, holding select, insert, update and
-- delete on `record_links` and nothing else. Every policy on `record_links`
-- applies to every role, and its restrictive tenancy policy reads the
-- caller's business setting, so the view and the function show the caller's
-- business alone, as the table did. The view is a security barrier, so a
-- caller's condition never runs on a row the view leaves out.
--
-- The map read models' role (20261006181500) and the backup identity keep
-- their reads of `record_links`: neither is the application, and the map
-- functions read `blocks` links, which never end. Roles, grants, a view and
-- six functions: no row changes.

-- The role is the cluster's, shared by every database on it: made with every
-- attribute said out loud, altered only when one made earlier differs.
do $$ begin
  create role ops_astro_link_path nologin nosuperuser nocreatedb nocreaterole noreplication
    nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'ops_astro_link_path'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
           or rolbypassrls)) then
    alter role ops_astro_link_path nologin nosuperuser nocreatedb nocreaterole noreplication
      nobypassrls;
  end if;
end $$;

-- It holds no other role, whoever granted it, and the run stops if one is left.
do $$
declare
  held record;
begin
  for held in
    select g.rolname as granted, r.rolname as member, b.rolname as grantor
      from pg_catalog.pg_auth_members m
      join pg_catalog.pg_roles g on g.oid = m.roleid
      join pg_catalog.pg_roles r on r.oid = m.member
      join pg_catalog.pg_roles b on b.oid = m.grantor
     where r.rolname = 'ops_astro_link_path'
  loop
    execute pg_catalog.format('revoke %I from %I granted by %I', held.granted, held.member,
                              held.grantor);
  end loop;
  if exists (select from pg_catalog.pg_auth_members
              where member = 'ops_astro_link_path'::pg_catalog.regrole) then
    raise exception 'ops_astro_link_path still holds another role'
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- No role holds it, whoever granted it: a member would read `record_links`
-- through it. Only the migrator's own membership is left, and only while it
-- can neither act as the role nor inherit its rights (a login that is no
-- superuser is given the right to administer each role it makes). The run
-- stops if anything else is left.
do $$
declare
  held record;
begin
  for held in
    select r.rolname as member, b.rolname as grantor
      from pg_catalog.pg_auth_members m
      join pg_catalog.pg_roles r on r.oid = m.member
      join pg_catalog.pg_roles b on b.oid = m.grantor
     where m.roleid = 'ops_astro_link_path'::pg_catalog.regrole
       and r.rolname <> current_user
  loop
    execute pg_catalog.format('revoke ops_astro_link_path from %I granted by %I', held.member,
                              held.grantor);
  end loop;
  if exists (select from pg_catalog.pg_auth_members m
              where m.roleid = 'ops_astro_link_path'::pg_catalog.regrole
                and (m.member <> (select oid from pg_catalog.pg_roles where rolname = current_user)
                     or m.inherit_option or m.set_option)) then
    raise exception 'a role still holds ops_astro_link_path'
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- Nothing but what is granted below, whatever a role made earlier held.
revoke all on all tables in schema public from ops_astro_link_path;
-- A hosted migrator cannot revoke on unrelated functions owned by restricted
-- roles. Visit only explicit grants to this role, and refuse any left behind.
do $$
declare
  held record;
begin
  for held in
    select p.oid, p.oid::pg_catalog.regprocedure as signature
      from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::pg_catalog.regnamespace
       and exists (select from pg_catalog.aclexplode(p.proacl) a
                    where a.grantee = 'ops_astro_link_path'::pg_catalog.regrole)
  loop
    execute pg_catalog.format('revoke all on function %s from ops_astro_link_path',
                              held.signature);
    if exists (select from pg_catalog.pg_proc p,
                           lateral pg_catalog.aclexplode(p.proacl) a
                where p.oid = held.oid
                  and a.grantee = 'ops_astro_link_path'::pg_catalog.regrole) then
      raise exception 'ops_astro_link_path still holds a function privilege'
        using errcode = 'insufficient_privilege';
    end if;
  end loop;
end $$;
grant usage on schema public to ops_astro_link_path;
grant execute on function public.app_business_id() to ops_astro_link_path;
grant select, insert, update, delete on public.record_links to ops_astro_link_path;

-- The application holds nothing on the table, column grants included.
revoke all on public.record_links from ops_astro_app;

create view public.live_record_links
  with (security_invoker = false, security_barrier = true)
as
  select l.business_id, l.id, l.link_type, l.from_record_id, l.to_record_id, l.created_at,
         l.role, l.started_at, l.ended_at, l.ended_by_actor_id, l.is_main
    from public.record_links l
   where l.ended_at is null
  with local check option;

create function public.contact_link_history(client_id uuid, person_id uuid)
  returns table (role text, started_at timestamptz, ended_at timestamptz)
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
as $$
  select l.role, l.started_at, l.ended_at
    from public.record_links l
   where l.business_id = public.app_business_id()
     and l.link_type = 'contact'
     and l.from_record_id = contact_link_history.client_id
     and l.to_record_id = contact_link_history.person_id
$$;

create function public.delete_record_links(record_ids uuid[])
  returns integer
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
as $$
  with gone as (
    delete from public.record_links l
     where l.business_id = public.app_business_id()
       and (l.from_record_id = any (delete_record_links.record_ids)
            or l.to_record_id = any (delete_record_links.record_ids))
    returning 1)
  select pg_catalog.count(*)::integer from gone
$$;

create function public.end_contact_link(link_id uuid, actor_id uuid)
  returns boolean
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
as $$
  with ended as (
    update public.record_links l
       set ended_at = greatest(now(), l.started_at),
           ended_by_actor_id = end_contact_link.actor_id,
           is_main = false
     where l.business_id = public.app_business_id()
       and l.id = end_contact_link.link_id
       and l.link_type = 'contact'
       and l.ended_at is null
    returning 1)
  select exists (select from ended)
$$;

create function public.contact_link_lock(client_id uuid, person_id uuid)
  returns table (link_id uuid, is_main boolean)
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
as $$
  select l.id, l.is_main
    from public.record_links l
   where l.business_id = public.app_business_id()
     and l.link_type = 'contact'
     and l.from_record_id = contact_link_lock.client_id
     and l.to_record_id = contact_link_lock.person_id
     and l.ended_at is null
     for update
$$;

create function public.contact_link_set_main(client_id uuid, link_id uuid)
  returns integer
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
as $$
  select 1
    from public.record_links t
   where t.business_id = public.app_business_id()
     and t.link_type = 'contact'
     and t.from_record_id = contact_link_set_main.client_id
     and t.id = contact_link_set_main.link_id
     and t.ended_at is null
     for update;
  update public.record_links l
     set is_main = false
   where l.business_id = public.app_business_id()
     and l.link_type = 'contact'
     and l.from_record_id = contact_link_set_main.client_id
     and l.is_main
     and (contact_link_set_main.link_id is null
          or exists (select from public.record_links t
                      where t.business_id = public.app_business_id()
                        and t.link_type = 'contact'
                        and t.from_record_id = contact_link_set_main.client_id
                        and t.id = contact_link_set_main.link_id
                        and t.ended_at is null));
  with made as (
    update public.record_links l
       set is_main = true
     where l.business_id = public.app_business_id()
       and l.link_type = 'contact'
       and l.from_record_id = contact_link_set_main.client_id
       and l.id = contact_link_set_main.link_id
       and l.ended_at is null
    returning 1)
  select pg_catalog.count(*)::integer from made
$$;

create function public.contact_link_set_role(link_id uuid, new_role text)
  returns boolean
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
as $$
  with changed as (
    update public.record_links l
       set role = contact_link_set_role.new_role
     where l.business_id = public.app_business_id()
       and l.id = contact_link_set_role.link_id
       and l.link_type = 'contact'
       and l.ended_at is null
    returning 1)
  select exists (select from changed)
$$;

-- Every grant and revoke on the seven is made while the migrator owns them: a
-- migrating login that is no superuser (hosted, 20261005063514) may not make
-- one after the owner takes them. The ownership change carries each over.
revoke all on public.live_record_links from public;
grant select, insert, delete on public.live_record_links to ops_astro_app;
revoke all on function public.contact_link_history(uuid, uuid) from public;
grant execute on function public.contact_link_history(uuid, uuid) to ops_astro_app;
revoke all on function public.delete_record_links(uuid[]) from public;
grant execute on function public.delete_record_links(uuid[]) to ops_astro_app;
revoke all on function public.end_contact_link(uuid, uuid) from public;
grant execute on function public.end_contact_link(uuid, uuid) to ops_astro_app;
revoke all on function public.contact_link_lock(uuid, uuid) from public;
grant execute on function public.contact_link_lock(uuid, uuid) to ops_astro_app;
revoke all on function public.contact_link_set_main(uuid, uuid) from public;
grant execute on function public.contact_link_set_main(uuid, uuid) to ops_astro_app;
revoke all on function public.contact_link_set_role(uuid, text) from public;
grant execute on function public.contact_link_set_role(uuid, text) to ops_astro_app;

-- A hosted project grants its API roles all on every new relation and execute
-- on every new function by default (#2657): revoked here by name where those
-- roles exist.
do $$
declare
  api text;
begin
  for api in
    select rolname from pg_catalog.pg_roles
     where rolname in ('anon', 'authenticated', 'service_role')
  loop
    execute pg_catalog.format('revoke all on public.live_record_links from %I', api);
    execute pg_catalog.format(
      'revoke all on function public.contact_link_history(uuid, uuid) from %I', api);
    execute pg_catalog.format(
      'revoke all on function public.delete_record_links(uuid[]) from %I', api);
    execute pg_catalog.format(
      'revoke all on function public.end_contact_link(uuid, uuid) from %I', api);
    execute pg_catalog.format(
      'revoke all on function public.contact_link_lock(uuid, uuid) from %I', api);
    execute pg_catalog.format(
      'revoke all on function public.contact_link_set_main(uuid, uuid) from %I', api);
    execute pg_catalog.format(
      'revoke all on function public.contact_link_set_role(uuid, text) from %I', api);
  end loop;
end $$;

-- Said while the migrator still owns them: a migrator that is no superuser
-- may not comment on them once the owner takes them.
comment on view public.live_record_links is
  'The record links that have not ended: the application''s only way to read or write links.';
comment on function public.contact_link_history(uuid, uuid) is
  'Every contact link between a client and a person in the caller''s business, ended ones '
  'included: the application''s only way to see an ended link.';
comment on function public.contact_link_lock(uuid, uuid) is
  'Locks a client''s live contact link to a person in the caller''s business, answering its id '
  'and main mark.';
comment on function public.contact_link_set_main(uuid, uuid) is
  'Clears a client''s main contact in the caller''s business and, given a live link of that client, '
  'marks it main; given any other link, changes nothing.';
comment on function public.contact_link_set_role(uuid, text) is
  'Sets a live contact link''s role in the caller''s business.';
comment on function public.end_contact_link(uuid, uuid) is
  'Ends one live contact link in the caller''s business, naming who ended it: the application''s '
  'only way to end a link.';
comment on function public.delete_record_links(uuid[]) is
  'Deletes every link, ended ones included, with an end among these records in the caller''s '
  'business, before the records themselves go: trash and erasure.';
comment on role ops_astro_link_path is
  'Owns live_record_links and the link definers (history, delete, end, lock, main and role). Reads and writes record_links under row '
  'security; no login, no member, no membership.';

-- The owner takes them. A migrating login that is not a superuser needs to be
-- able to act as the new owner, and the owner needs CREATE on the schema for
-- the change, so both are held for these statements only and taken back.
do $$
declare
  migrator pg_catalog.text := current_user;
  superuser boolean := (select rolsuper from pg_catalog.pg_roles where rolname = current_user);
begin
  if not superuser then
    execute pg_catalog.format('grant ops_astro_link_path to %I with set true, inherit false',
                              migrator);
  end if;
  grant create on schema public to ops_astro_link_path;
  alter view public.live_record_links owner to ops_astro_link_path;
  alter function public.contact_link_history(uuid, uuid) owner to ops_astro_link_path;
  alter function public.delete_record_links(uuid[]) owner to ops_astro_link_path;
  alter function public.end_contact_link(uuid, uuid) owner to ops_astro_link_path;
  alter function public.contact_link_lock(uuid, uuid) owner to ops_astro_link_path;
  alter function public.contact_link_set_main(uuid, uuid) owner to ops_astro_link_path;
  alter function public.contact_link_set_role(uuid, text) owner to ops_astro_link_path;
  revoke create on schema public from ops_astro_link_path;
  if not superuser then
    execute pg_catalog.format('revoke ops_astro_link_path from %I granted by %I', migrator,
                              migrator);
  end if;
end $$;

-- The run stops if the application can still reach `record_links` itself, by
-- any privilege, on the table or a column, directly or through a role.
do $$
begin
  if pg_catalog.has_table_privilege('ops_astro_app', 'public.record_links',
       'select, insert, update, delete, truncate, references, trigger')
     or pg_catalog.has_any_column_privilege('ops_astro_app', 'public.record_links',
       'select, insert, update, references') then
    raise exception 'ops_astro_app still holds a privilege on public.record_links'
      using errcode = 'insufficient_privilege';
  end if;
  if exists (select from pg_catalog.pg_auth_members m
              where m.roleid = 'ops_astro_link_path'::pg_catalog.regrole
                and (m.inherit_option or m.set_option)) then
    raise exception 'a role can still act as ops_astro_link_path'
      using errcode = 'insufficient_privilege';
  end if;
end $$;
