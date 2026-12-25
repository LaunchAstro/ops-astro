-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- A grant is written only through `public.issue_grant` (#3698, part of #681).
-- Protected: authority.
--
-- The application role inserted grants itself and could rewrite any column of
-- one. Now one definer writes them, as `take_lease` writes leases and
-- `record_gate_decision` decisions. The application role keeps one update,
-- `revoked_at`, and writes it once.
--
-- The function inserts, then judges in one later statement, so the judgement
-- follows the waits of the insert, on a snapshot of its own. Only read
-- committed gives that; any other isolation is refused. The giver is a
-- person's own active actor, and as that person or that actor holds live one
-- of these:
--   * for a grant cut from another: that parent, delegable and covering it,
--     which it neither widens, deepens nor outlives (`EFFECTIVE`);
--   * `access:manage` over the business, for a person with an active
--     membership, over the business or one of its clients;
--   * `share` on a record that is not in the trash, or `access:share`, for a
--     person's `read` of that record;
--   * `access:share` on a client that is not archived, for a person's
--     `questionnaire:read` or `questionnaire:write` there (a client's login).
-- A grant with no parent is a person's and is not delegable: no act of the
-- application gives another kind.
--
-- One that is not covered answers null and leaves no row, so its caller
-- refuses as it always has. It takes no lock of its own: its callers hold the
-- access lock or the task. A call naming nothing answers null.
--
-- An installation's first grants, which nobody there can give, are the owner's
-- to insert (`scripts/ops/first-grants.ts`).
--
-- Going back is a forward migration granting insert and update again and
-- dropping the trigger.

-- The role is the cluster's, shared by every database on it: made with every
-- attribute said out loud, altered only when one made earlier differs.
do $$ begin
  create role ops_astro_grant_path nologin nosuperuser nocreatedb nocreaterole noreplication
    nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'ops_astro_grant_path'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
           or rolbypassrls)) then
    alter role ops_astro_grant_path nologin nosuperuser nocreatedb nocreaterole noreplication
      nobypassrls;
  end if;
end $$;

revoke all on all tables in schema public from ops_astro_grant_path;
grant usage on schema public to ops_astro_grant_path;
grant execute on function public.app_business_id() to ops_astro_grant_path;
grant select on public.grants, public.actors, public.people, public.memberships, public.clients,
  public.records, public.record_types
  to ops_astro_grant_path;
grant insert on public.grants to ops_astro_grant_path;

create function public.issue_grant(
  holder_kind text,
  holder_id uuid,
  reach_kind text,
  reach_id uuid,
  on_collection text,
  may_do text,
  delegable boolean,
  permits_delegation boolean,
  cut_from uuid,
  given_by uuid,
  ends_at timestamptz
) returns uuid
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
  written public.grants;
  judged_at timestamptz;
  covered boolean;
begin
  if holder_kind is null or holder_id is null or reach_kind is null or on_collection is null
     or may_do is null or delegable is null or permits_delegation is null or given_by is null then
    return null;
  end if;
  if business is null then
    raise exception 'grants: authority is given in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'grants: authority is given only at read committed'
      using errcode = 'check_violation';
  end if;

  insert into public.grants
    (business_id, id, subject_kind, subject_id, scope_kind, scope_id, collection, action,
     can_delegate, may_permit_delegation, parent_grant_id, granted_by_actor_id, expires_at)
  values
    (business, gen_random_uuid(), holder_kind, holder_id, reach_kind, reach_id, on_collection,
     may_do, delegable, permits_delegation, cut_from, given_by, ends_at)
  returning * into written;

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
  ), held as (
    -- What the giver holds, by their person or their actor; never the row judged.
    select e.*
      from public.actors a
      join effective e
        on (e.subject_kind = 'person' and e.subject_id = a.person_id)
           or (e.subject_kind = 'actor' and e.subject_id = a.id)
     where a.business_id = business and a.id = written.granted_by_actor_id
       and a.kind = 'person' and a.active and e.id <> written.id
  )
  select case
    when written.parent_grant_id is not null then
      exists (select 1 from held h where h.id = written.parent_grant_id)
      and exists (select 1 from effective e where e.id = written.id)
    else
      written.subject_kind = 'person'
      and not written.can_delegate and not written.may_permit_delegation
      and exists (select 1 from public.people p
                   where p.business_id = business and p.id = written.subject_id)
      and (
        (written.scope_kind in ('business', 'party')
         and exists (select 1 from held h
                      where h.collection = 'access' and h.action = 'manage'
                        and h.scope_kind = 'business')
         and exists (select 1 from public.memberships m
                      where m.business_id = business and m.person_id = written.subject_id
                        and m.active)
         and (written.scope_kind = 'business'
              or exists (select 1 from public.clients c
                          where c.business_id = business and c.id = written.scope_id)))
        or (written.scope_kind = 'record' and written.action = 'read'
            and exists (select 1 from held h
                         where h.collection in (written.collection, 'access')
                           and h.action = 'share'
                           and (h.scope_kind = 'business'
                                or (h.scope_kind = 'record' and h.scope_id = written.scope_id)))
            and exists (select 1 from public.records r
                          join public.record_types t
                            on t.business_id = r.business_id and t.id = r.record_type_id
                         where r.business_id = business and r.id = written.scope_id
                           and t.key = written.collection and r.deleted_at is null))
        or (written.scope_kind = 'party' and written.collection = 'questionnaire'
            and written.action in ('read', 'write')
            and exists (select 1 from held h
                         where h.collection = 'access' and h.action = 'share'
                           and (h.scope_kind = 'business'
                                or (h.scope_kind = 'party' and h.scope_id = written.scope_id)))
            and exists (select 1 from public.clients c
                         where c.business_id = business and c.id = written.scope_id
                           and c.archived_at is null)))
    end
    into covered;

  if covered is not true then
    raise exception using errcode = 'OAG01', message = 'grants: not the giver''s to give';
  end if;
  return written.id;
exception when sqlstate 'OAG01' then
  -- The block's own savepoint took the row back with it.
  return null;
end;
$$;

-- Every grant and revoke on it is made while the migrator owns it: a migrating
-- login that is no superuser may not make one after the new owner takes it.
revoke all on function public.issue_grant(text, uuid, text, uuid, text, text, boolean,
  boolean, uuid, uuid, timestamptz) from public;
grant execute on function public.issue_grant(text, uuid, text, uuid, text, text, boolean,
  boolean, uuid, uuid, timestamptz) to ops_astro_app;

-- A hosted project may grant its API roles execute on a new function (#2657).
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function public.issue_grant(text, uuid, text, uuid, text, text, boolean,
      boolean, uuid, uuid, timestamptz) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function public.issue_grant(text, uuid, text, uuid, text, text, boolean,
      boolean, uuid, uuid, timestamptz) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function public.issue_grant(text, uuid, text, uuid, text, text, boolean,
      boolean, uuid, uuid, timestamptz) from service_role;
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
    grant ops_astro_grant_path to current_user with set true, inherit false;
  end if;
  grant create on schema public to ops_astro_grant_path;
  alter function public.issue_grant(text, uuid, text, uuid, text, text, boolean,
    boolean, uuid, uuid, timestamptz)
    owner to ops_astro_grant_path;
  revoke create on schema public from ops_astro_grant_path;
  if not superuser then
    revoke ops_astro_grant_path from current_user granted by current_user;
  end if;
end $$;

-- Written once: a revocation is never moved or undone. Judged where row security
-- binds the writer, so it holds the application and leaves the owner a repair.
create function public.grants_revoked_once()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at
     and pg_catalog.row_security_active('public.grants') then
    raise exception 'grants: a revocation is written once'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.grants_revoked_once() from public;

create trigger grants_revoked_once before update on public.grants
  for each row execute function public.grants_revoked_once();

revoke insert, update on public.grants from ops_astro_app;
grant update (revoked_at) on public.grants to ops_astro_app;

-- The run stops if the application can still write a grant itself or change more
-- of one than its revocation, or if any role can act as the path's, or the
-- path's as another.
do $$ begin
  if pg_catalog.has_table_privilege('ops_astro_app', 'public.grants',
       'insert, update, delete, truncate')
     or pg_catalog.has_any_column_privilege('ops_astro_app', 'public.grants', 'insert')
     or exists (select from pg_catalog.pg_attribute a
                 where a.attrelid = 'public.grants'::pg_catalog.regclass and a.attnum > 0
                   and not a.attisdropped and a.attname <> 'revoked_at'
                   and pg_catalog.has_column_privilege('ops_astro_app', a.attrelid, a.attnum,
                                                       'update')) then
    raise exception 'ops_astro_app can still write public.grants'
      using errcode = 'insufficient_privilege';
  end if;
  if exists (select from pg_catalog.pg_auth_members m
              where m.member = 'ops_astro_grant_path'::pg_catalog.regrole
                 or (m.roleid = 'ops_astro_grant_path'::pg_catalog.regrole
                     and (m.inherit_option or m.set_option))) then
    raise exception 'ops_astro_grant_path is a member of a role, or a role can act as it'
      using errcode = 'insufficient_privilege';
  end if;
end $$;
