-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- A delegation is written only through `public.mint_delegation`, and its expiry
-- moved only by `public.renew_delegation` (#3697, part of #681). Protected:
-- authority.
--
-- The application role inserted delegations itself and could change any column
-- the 0022 and 0100 triggers leave open. Now one definer writes them, as
-- `issue_grant` writes grants. The application role keeps three updates,
-- `revoked_at`, `revocation_cause` and `settled_at`, and writes each end once.
--
-- The mint inserts, then judges in one later statement, so the judgement
-- follows the insert's waits (on its unique index, its foreign keys and a
-- child's parent) on a snapshot of its own. Only read committed gives that; any
-- other isolation is refused. It asks:
--   * whoever minted it is the delegating person's own acting identity;
--   * no action is one an agent never holds, and it has not already expired;
--   * a child's parent is still live by the clock (0100 holds the rest);
--   * the person holds live every pair the purpose reaches, over the business,
--     as `EFFECTIVE` judges. A launch may instead rest on a grant for its own
--     task, or on one its launcher's active acting identity holds.
-- It answers `minted`; `already_live` when the agent holds the purpose; and
-- `not_covered`, leaving no row, so its caller refuses as it always has.
--
-- The renewal locks the lease, then the delegation, in the order every caller
-- does, and copies the lease's expiry only while that lease is the
-- delegation's own, live by the clock after both waits and inside a lease's
-- lifetime. Otherwise it changes nothing and answers false. A call naming nothing
-- answers null, of either.
--
-- Going back is a forward migration granting insert and update again and
-- dropping the trigger.

-- The role is the cluster's, shared by every database on it: made with every
-- attribute said out loud, altered only when one made earlier differs.
do $$ begin
  create role ops_astro_delegation_path nologin nosuperuser nocreatedb nocreaterole noreplication
    nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'ops_astro_delegation_path'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
           or rolbypassrls)) then
    alter role ops_astro_delegation_path nologin nosuperuser nocreatedb nocreaterole noreplication
      nobypassrls;
  end if;
end $$;

revoke all on all tables in schema public from ops_astro_delegation_path;
grant usage on schema public to ops_astro_delegation_path;
grant execute on function public.app_business_id() to ops_astro_delegation_path;
grant select on public.delegations, public.grants, public.actors, public.memberships,
  public.records, public.record_types, public.leases
  to ops_astro_delegation_path;
grant insert, update (expires_at) on public.delegations to ops_astro_delegation_path;
-- The renewal reads the lease `for update`, and Postgres asks an update privilege
-- for that. No statement of its own writes the column.
grant update (released_at) on public.leases to ops_astro_delegation_path;

create function public.mint_delegation(
  minted uuid,
  agent uuid,
  person uuid,
  minter uuid,
  for_purpose text,
  on_collections text[],
  may_do text[],
  on_record uuid,
  digest text,
  key_id text,
  ends_at timestamptz,
  parent uuid
) returns text
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
  written public.delegations;
  judged_at timestamptz;
  launched boolean;
  covered boolean;
begin
  if minted is null or agent is null or person is null or minter is null or for_purpose is null
     or on_collections is null or may_do is null or on_record is null or digest is null
     or key_id is null or ends_at is null then
    return null;
  end if;
  if business is null then
    raise exception 'delegations: a delegation is minted in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'delegations: a delegation is minted only at read committed'
      using errcode = 'check_violation';
  end if;

  insert into public.delegations
    (business_id, id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose, collections,
     actions, purpose_scope_kind, purpose_scope_id, credential_hash, credential_scheme,
     credential_key_id, expires_at, parent_delegation_id)
  values
    (business, minted, agent, person, minter, for_purpose, on_collections, may_do, 'record',
     on_record, digest, 'hmac-sha256-v1', key_id, ends_at, parent)
  on conflict (business_id, agent_actor_id, purpose)
    where revoked_at is null and settled_at is null do nothing
  returning * into written;
  if not found then
    return 'already_live';
  end if;

  judged_at := clock_timestamp();
  launched := written.parent_delegation_id is null
    and written.purpose = 'launch_' || replace(written.purpose_scope_id::text, '-', '');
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
  ), asked as (
    -- A purpose's pairs, less those a collection never carries (delegation-keys.ts).
    select c.collection, a.action
      from unnest(written.collections) as c (collection)
      cross join unnest(written.actions) as a (action)
     where not (c.collection = 'run' and a.action <> 'write')
       and not (c.collection = 'docs' and a.action not in ('read', 'write'))
  ), held as (
    select e.collection, e.action
      from effective e
     where ((e.subject_kind = 'person' and e.subject_id = written.delegate_person_id)
            or (launched and e.subject_kind = 'actor'
                and e.subject_id = written.minted_by_actor_id
                and exists (select 1 from public.actors a
                             where a.business_id = business and a.id = e.subject_id and a.active)))
       and (e.scope_kind = 'business'
            or (launched and e.scope_kind = 'record' and e.scope_id = written.purpose_scope_id)
            -- A client's `task:read` reaches its live tasks for active staff (client-task-read.ts).
            or (launched and e.scope_kind = 'party' and e.collection = 'task' and e.action = 'read'
                and exists (select 1 from public.records r
                              join public.record_types t
                                on t.business_id = r.business_id and t.id = r.record_type_id
                             where r.business_id = business and r.id = written.purpose_scope_id
                               and t.key = 'task' and r.uuid_7 = e.scope_id
                               and r.deleted_at is null)
                and exists (select 1 from public.memberships m
                             where m.business_id = business
                               and m.person_id = written.delegate_person_id and m.active
                               and m.role_key in ('owner', 'admin', 'member'))))
  )
  select written.expires_at > judged_at
         and not (written.actions && array['decide', 'share', 'manage'])
         and exists (select 1 from public.actors a
                      where a.business_id = business and a.id = written.minted_by_actor_id
                        and a.kind = 'person' and a.person_id = written.delegate_person_id)
         and (written.parent_delegation_id is null
              or exists (select 1 from public.delegations p
                          where p.business_id = business and p.id = written.parent_delegation_id
                            and p.revoked_at is null and p.settled_at is null
                            and p.expires_at > judged_at))
         and exists (select 1 from asked)
         and not exists (select 1 from asked q
                          where not exists (select 1 from held h
                                             where h.collection = q.collection
                                               and h.action = q.action))
    into covered;

  if covered is not true then
    raise exception using errcode = 'OAD01', message = 'delegations: not the person''s to delegate';
  end if;
  return 'minted';
exception when sqlstate 'OAD01' then
  -- The block's own savepoint took the row back with it.
  return 'not_covered';
end;
$$;

create function public.renew_delegation(renewed uuid, by_lease uuid)
  returns boolean
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
begin
  if renewed is null or by_lease is null then
    return null;
  end if;
  if business is null then
    raise exception 'delegations: a delegation is renewed in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'delegations: a delegation is renewed only at read committed'
      using errcode = 'check_violation';
  end if;
  -- The lease first, then the delegation, as `acquire` orders them (locks.ts).
  perform 1 from public.leases l where l.business_id = business and l.id = by_lease for update;
  perform 1 from public.delegations d where d.business_id = business and d.id = renewed for update;
  update public.delegations d
     set expires_at = l.expires_at
    from public.leases l
   where d.business_id = business and d.id = renewed
     and d.revoked_at is null and d.settled_at is null
     and l.business_id = business and l.id = by_lease and l.delegation_id = d.id
     and l.state = 'live' and l.expires_at > clock_timestamp()
     and l.expires_at <= l.acquired_at + interval '8 hours';
  return found;
end;
$$;

-- Every grant and revoke on it is made while the migrator owns it: a migrating
-- login that is no superuser may not make one after the new owner takes it.
revoke all on function public.mint_delegation(uuid, uuid, uuid, uuid, text, text[],
  text[], uuid, text, text, timestamptz, uuid) from public;
grant execute on function public.mint_delegation(uuid, uuid, uuid, uuid, text, text[],
  text[], uuid, text, text, timestamptz, uuid) to ops_astro_app;

-- A hosted project may grant its API roles execute on a new function (#2657).
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function public.mint_delegation(uuid, uuid, uuid, uuid, text, text[],
      text[], uuid, text, text, timestamptz, uuid) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function public.mint_delegation(uuid, uuid, uuid, uuid, text, text[],
      text[], uuid, text, text, timestamptz, uuid) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function public.mint_delegation(uuid, uuid, uuid, uuid, text, text[],
      text[], uuid, text, text, timestamptz, uuid) from service_role;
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
    grant ops_astro_delegation_path to current_user with set true, inherit false;
  end if;
  grant create on schema public to ops_astro_delegation_path;
  alter function public.mint_delegation(uuid, uuid, uuid, uuid, text, text[],
    text[], uuid, text, text, timestamptz, uuid)
    owner to ops_astro_delegation_path;
  revoke create on schema public from ops_astro_delegation_path;
  if not superuser then
    revoke ops_astro_delegation_path from current_user granted by current_user;
  end if;
end $$;

-- The same for the renewal.
revoke all on function public.renew_delegation(uuid, uuid) from public;
grant execute on function public.renew_delegation(uuid, uuid) to ops_astro_app;

-- A hosted project may grant its API roles execute on a new function (#2657).
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function public.renew_delegation(uuid, uuid) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function public.renew_delegation(uuid, uuid) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function public.renew_delegation(uuid, uuid) from service_role;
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
    grant ops_astro_delegation_path to current_user with set true, inherit false;
  end if;
  grant create on schema public to ops_astro_delegation_path;
  alter function public.renew_delegation(uuid, uuid)
    owner to ops_astro_delegation_path;
  revoke create on schema public from ops_astro_delegation_path;
  if not superuser then
    revoke ops_astro_delegation_path from current_user granted by current_user;
  end if;
end $$;

-- Each end is written once: a revocation or a settlement is never moved or
-- undone. Judged where row security binds the writer, so it holds the
-- application and leaves the owner a repair. 0023 already fixes the cause.
create function public.delegations_end_once()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if ((old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at)
      or (old.settled_at is not null and new.settled_at is distinct from old.settled_at))
     and pg_catalog.row_security_active('public.delegations') then
    raise exception 'delegations: a delegation''s end is written once'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.delegations_end_once() from public;

create trigger delegations_end_once before update on public.delegations
  for each row execute function public.delegations_end_once();

revoke insert, update on public.delegations from ops_astro_app;
grant update (revoked_at, revocation_cause, settled_at) on public.delegations to ops_astro_app;

-- The run stops if the application can still write a delegation itself or change
-- more of one than its end, or if any role can act as the path's, or the path's
-- as another.
do $$ begin
  if pg_catalog.has_table_privilege('ops_astro_app', 'public.delegations',
       'insert, update, delete, truncate')
     or pg_catalog.has_any_column_privilege('ops_astro_app', 'public.delegations', 'insert')
     or exists (select from pg_catalog.pg_attribute a
                 where a.attrelid = 'public.delegations'::pg_catalog.regclass and a.attnum > 0
                   and not a.attisdropped
                   and a.attname not in ('revoked_at', 'revocation_cause', 'settled_at')
                   and pg_catalog.has_column_privilege('ops_astro_app', a.attrelid, a.attnum,
                                                       'update')) then
    raise exception 'ops_astro_app can still write public.delegations'
      using errcode = 'insufficient_privilege';
  end if;
  if exists (select from pg_catalog.pg_auth_members m
              where m.member = 'ops_astro_delegation_path'::pg_catalog.regrole
                 or (m.roleid = 'ops_astro_delegation_path'::pg_catalog.regrole
                     and (m.inherit_option or m.set_option))) then
    raise exception 'ops_astro_delegation_path is a member of a role, or a role can act as it'
      using errcode = 'insufficient_privilege';
  end if;
end $$;
