-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- An acting identity is written only through `public.create_person_actor`,
-- `public.create_agent_actor` and `public.create_worker_actor` (#3699, part of
-- #681), one for each kind. Protected: authority.
--
-- The application role inserted actors itself, could turn one into another and
-- could delete one. Now one definer role writes them, as `issue_grant` writes
-- grants. The application role keeps three updates, `display_name`, `active` and
-- `deactivated_at`, and an identity it has ended stays ended.
--
-- The person's and the agent's insert, then judge in one later statement, so the
-- judgement follows the waits of the insert, on a snapshot of its own. Only
-- read committed gives that; any other isolation is refused.
--   * A person's own identity: whoever lets them in is another person's active
--     actor, and as that person or that actor holds live `access:manage` over
--     the business, or `access:share` over it or at the client named.
--   * An agent: the person it is made for is an active member with an active
--     actor of their own. A named agent is theirs; an unnamed one, which holds
--     an agent credential, is nobody's.
-- One that is not covered answers null and leaves no row, so its caller refuses
-- as it always has. The worker is the business's one: asked again, it answers
-- the one already there. Its caller holds the worker's own lock.
-- A call naming nothing answers null, of each.
--
-- A business's first people are the owner's to insert (`scripts/ops/first-grants.ts`).
--
-- Going back is a forward migration granting insert, update and delete again and
-- dropping the trigger.

-- The role is the cluster's, shared by every database on it: made with every
-- attribute said out loud, altered only when one made earlier differs.
do $$ begin
  create role ops_astro_actor_path nologin nosuperuser nocreatedb nocreaterole noreplication
    nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'ops_astro_actor_path'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
           or rolbypassrls)) then
    alter role ops_astro_actor_path nologin nosuperuser nocreatedb nocreaterole noreplication
      nobypassrls;
  end if;
end $$;

revoke all on all tables in schema public from ops_astro_actor_path;
grant usage on schema public to ops_astro_actor_path;
grant execute on function public.app_business_id() to ops_astro_actor_path;
grant select on public.actors, public.grants, public.memberships to ops_astro_actor_path;
grant insert on public.actors to ops_astro_actor_path;

create function public.create_person_actor(
  minted uuid,
  person uuid,
  let_in_by uuid,
  at_client uuid
) returns uuid
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
  judged_at timestamptz;
  covered boolean;
begin
  if minted is null or person is null or let_in_by is null then
    return null;
  end if;
  if business is null then
    raise exception 'actors: an identity is made in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'actors: an identity is made only at read committed'
      using errcode = 'check_violation';
  end if;

  insert into public.actors (business_id, id, kind, person_id)
  values (business, minted, 'person', person);

  judged_at := clock_timestamp();
  with recursive effective as (
    -- `EFFECTIVE` (effective.ts), as `take_lease` reads it.
    select g.*, 1 as depth
      from public.grants g
     where g.business_id = business and g.parent_grant_id is null
       and g.revoked_at is null and (g.expires_at is null or g.expires_at > judged_at)
    union all
    select c.*, p.depth + 1
      from public.grants c
      join effective p on p.id = c.parent_grant_id
     where c.business_id = business and p.depth < 8
       and c.revoked_at is null and (c.expires_at is null or c.expires_at > judged_at)
       and p.can_delegate and c.collection = p.collection and c.action = p.action
       and (p.scope_kind = 'business'
            or (c.scope_kind = p.scope_kind and c.scope_id is not distinct from p.scope_id))
       and (not c.can_delegate or p.may_permit_delegation)
       and not c.may_permit_delegation
       and (p.expires_at is null or (c.expires_at is not null and c.expires_at <= p.expires_at))
  )
  select exists (
    select 1
      from public.actors a
      join effective e
        on (e.subject_kind = 'person' and e.subject_id = a.person_id)
           or (e.subject_kind = 'actor' and e.subject_id = a.id)
     where a.business_id = business and a.id = let_in_by and a.kind = 'person' and a.active
       and a.person_id <> person
       and e.collection = 'access'
       and ((e.action in ('share', 'manage') and e.scope_kind = 'business')
            or (e.action = 'share' and e.scope_kind = 'party' and e.scope_id = at_client)))
    into covered;

  if covered is not true then
    raise exception using errcode = 'OAA01', message = 'actors: not theirs to let in';
  end if;
  return minted;
exception when sqlstate 'OAA01' then
  -- The block's own savepoint took the row back with it.
  return null;
end;
$$;

create function public.create_agent_actor(minted uuid, made_for uuid, agent_name text)
  returns uuid
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
begin
  if minted is null or made_for is null then
    return null;
  end if;
  if business is null then
    raise exception 'actors: an identity is made in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'actors: an identity is made only at read committed'
      using errcode = 'check_violation';
  end if;

  insert into public.actors (business_id, id, kind, person_id, display_name, owner_person_id)
  values (business, minted, 'agent', null, agent_name,
          case when agent_name is null then null else made_for end);

  if not exists (
    select 1
      from public.memberships m
      join public.actors a
        on a.business_id = m.business_id and a.person_id = m.person_id
       and a.kind = 'person' and a.active
     where m.business_id = business and m.person_id = made_for and m.active
       and m.role_key in ('owner', 'admin', 'member')
  ) then
    raise exception using errcode = 'OAA01', message = 'actors: not a member''s agent';
  end if;
  return minted;
exception when sqlstate 'OAA01' then
  return null;
end;
$$;

create function public.create_worker_actor(minted uuid) returns uuid
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
  standing uuid;
begin
  if minted is null then
    return null;
  end if;
  if business is null then
    raise exception 'actors: an identity is made in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  select a.id into standing from public.actors a
   where a.business_id = business and a.kind = 'worker' order by a.id limit 1;
  if found then
    return standing;
  end if;
  insert into public.actors (business_id, id, kind) values (business, minted, 'worker');
  return minted;
end;
$$;

-- Every grant and revoke on it is made while the migrator owns it: a migrating
-- login that is no superuser may not make one after the new owner takes it.
revoke all on function public.create_person_actor(uuid, uuid, uuid, uuid) from public;
grant execute on function public.create_person_actor(uuid, uuid, uuid, uuid) to ops_astro_app;

-- A hosted project may grant its API roles execute on a new function (#2657).
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function public.create_person_actor(uuid, uuid, uuid, uuid) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function public.create_person_actor(uuid, uuid, uuid, uuid) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function public.create_person_actor(uuid, uuid, uuid, uuid) from service_role;
  end if;
end $$;

-- The role takes it. A migrating login that is no superuser must be able to act
-- as the new owner, and the owner needs CREATE on the schema for the change:
-- both are held for these statements only (as in 20261210013841).
do $$
declare
  superuser constant boolean :=
    (select rolsuper from pg_catalog.pg_roles where rolname = current_user);
begin
  if not superuser then
    grant ops_astro_actor_path to current_user with set true, inherit false;
  end if;
  grant create on schema public to ops_astro_actor_path;
  alter function public.create_person_actor(uuid, uuid, uuid, uuid)
    owner to ops_astro_actor_path;
  revoke create on schema public from ops_astro_actor_path;
  if not superuser then
    revoke ops_astro_actor_path from current_user granted by current_user;
  end if;
end $$;

-- The same for the agent's.
revoke all on function public.create_agent_actor(uuid, uuid, text) from public;
grant execute on function public.create_agent_actor(uuid, uuid, text) to ops_astro_app;

-- A hosted project may grant its API roles execute on a new function (#2657).
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function public.create_agent_actor(uuid, uuid, text) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function public.create_agent_actor(uuid, uuid, text) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function public.create_agent_actor(uuid, uuid, text) from service_role;
  end if;
end $$;

-- The role takes it. A migrating login that is no superuser must be able to act
-- as the new owner, and the owner needs CREATE on the schema for the change:
-- both are held for these statements only (as in 20261210013841).
do $$
declare
  superuser constant boolean :=
    (select rolsuper from pg_catalog.pg_roles where rolname = current_user);
begin
  if not superuser then
    grant ops_astro_actor_path to current_user with set true, inherit false;
  end if;
  grant create on schema public to ops_astro_actor_path;
  alter function public.create_agent_actor(uuid, uuid, text)
    owner to ops_astro_actor_path;
  revoke create on schema public from ops_astro_actor_path;
  if not superuser then
    revoke ops_astro_actor_path from current_user granted by current_user;
  end if;
end $$;

-- The same for the worker's.
revoke all on function public.create_worker_actor(uuid) from public;
grant execute on function public.create_worker_actor(uuid) to ops_astro_app;

-- A hosted project may grant its API roles execute on a new function (#2657).
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function public.create_worker_actor(uuid) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function public.create_worker_actor(uuid) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function public.create_worker_actor(uuid) from service_role;
  end if;
end $$;

-- The role takes it. A migrating login that is no superuser must be able to act
-- as the new owner, and the owner needs CREATE on the schema for the change:
-- both are held for these statements only (as in 20261210013841).
do $$
declare
  superuser constant boolean :=
    (select rolsuper from pg_catalog.pg_roles where rolname = current_user);
begin
  if not superuser then
    grant ops_astro_actor_path to current_user with set true, inherit false;
  end if;
  grant create on schema public to ops_astro_actor_path;
  alter function public.create_worker_actor(uuid)
    owner to ops_astro_actor_path;
  revoke create on schema public from ops_astro_actor_path;
  if not superuser then
    revoke ops_astro_actor_path from current_user granted by current_user;
  end if;
end $$;

-- An identity that was ended stays ended, at the time it ended. Judged where row
-- security binds the writer, so it holds the application and leaves the owner's
-- restore (scripts/ops/agent-login-phases.ts).
create function public.actors_end_once()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if not old.active and (new.active or new.deactivated_at is distinct from old.deactivated_at)
     and pg_catalog.row_security_active('public.actors') then
    raise exception 'actors: an identity that was ended stays ended'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.actors_end_once() from public;

create trigger actors_end_once before update on public.actors
  for each row execute function public.actors_end_once();

revoke insert, update, delete on public.actors from ops_astro_app;
grant update (display_name, active, deactivated_at) on public.actors to ops_astro_app;

-- The run stops if the application can still write an identity itself or change
-- more of one than its name and its end, or if any role can act as the path's,
-- or the path's as another.
do $$ begin
  if pg_catalog.has_table_privilege('ops_astro_app', 'public.actors',
       'insert, update, delete, truncate')
     or pg_catalog.has_any_column_privilege('ops_astro_app', 'public.actors', 'insert')
     or exists (select from pg_catalog.pg_attribute a
                 where a.attrelid = 'public.actors'::pg_catalog.regclass and a.attnum > 0
                   and not a.attisdropped
                   and a.attname not in ('display_name', 'active', 'deactivated_at')
                   and pg_catalog.has_column_privilege('ops_astro_app', a.attrelid, a.attnum,
                                                       'update')) then
    raise exception 'ops_astro_app can still write public.actors'
      using errcode = 'insufficient_privilege';
  end if;
  if exists (select from pg_catalog.pg_auth_members m
              where m.member = 'ops_astro_actor_path'::pg_catalog.regrole
                 or (m.roleid = 'ops_astro_actor_path'::pg_catalog.regrole
                     and (m.inherit_option or m.set_option))) then
    raise exception 'ops_astro_actor_path is a member of a role, or a role can act as it'
      using errcode = 'insufficient_privilege';
  end if;
end $$;
