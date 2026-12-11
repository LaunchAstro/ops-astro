-- SPDX-License-Identifier: AGPL-3.0-only
-- Historical person notes remain notes. No rows or decisions are rewritten.
alter table public.review_astra_reviews
  add column lease_id uuid,
  add column lease_fence bigint,
  add column delegation_id uuid,
  add constraint review_astra_reviews_run_complete check (
    (lease_id is null and lease_fence is null and delegation_id is null) or
    (lease_id is not null and lease_fence is not null and delegation_id is not null)
  ),
  add constraint review_astra_reviews_lease_fkey foreign key (business_id, lease_id)
    references public.leases (business_id, id),
  add constraint review_astra_reviews_delegation_fkey foreign key (business_id, delegation_id)
    references public.delegations (business_id, id);

create function public.review_astra_reviews_provenance()
  returns trigger language plpgsql security invoker
  set search_path = pg_catalog, public
as $$
declare
  task uuid;
  revision public.review_revisions%rowtype;
  lease public.leases%rowtype;
  delegation public.delegations%rowtype;
  instant timestamptz;
begin
  if new.business_id is distinct from (select public.app_business_id()) then return new; end if;
  select task_id into task from public.reviews
    where business_id = new.business_id and id = new.review_id for update;
  select * into revision from public.review_revisions
    where business_id = new.business_id and review_id = new.review_id
    order by number desc limit 1;
  if revision.id is distinct from new.revision_id or revision.digest is distinct from new.digest then
    raise exception 'review_astra_reviews_provenance: stale revision' using errcode = 'check_violation';
  end if;
  if new.delegation_id is null then
    if not exists (select 1 from public.actors
      where business_id = new.business_id and id = new.recorded_by_actor_id
        and kind = 'person' and person_id = new.recorded_by_person_id and active) then
      raise exception 'review_astra_reviews_provenance: a person records their own note'
        using errcode = 'check_violation';
    end if;
  else
    select * into lease from public.leases
      where business_id = new.business_id and id = new.lease_id for share;
    select * into delegation from public.delegations
      where business_id = new.business_id and id = new.delegation_id for share;
    perform 1 from public.actors
      where business_id = new.business_id and id = new.recorded_by_actor_id for share;
    instant := clock_timestamp();
    if lease.id is null or delegation.id is null or lease.task_id <> task
      or lease.fence <> new.lease_fence or lease.state <> 'live' or lease.expires_at <= instant
      or lease.holder_actor_id <> new.recorded_by_actor_id
      or lease.delegation_id is distinct from new.delegation_id
      or delegation.agent_actor_id <> new.recorded_by_actor_id
      or delegation.delegate_person_id <> new.recorded_by_person_id
      or delegation.purpose <> 'astra_review' or delegation.purpose_scope_kind <> 'record'
      or delegation.purpose_scope_id <> task
      or not ('review' = any(delegation.collections) and 'write' = any(delegation.actions))
      or delegation.revoked_at is not null or delegation.settled_at is not null
      or delegation.expires_at <= instant
      or revision.created_by_actor_id = new.recorded_by_actor_id
      or revision.delegation_id is not distinct from new.delegation_id
      or not exists (select 1 from public.actors
        where business_id = new.business_id and id = new.recorded_by_actor_id
          and kind = 'agent' and active) then
      raise exception 'review_astra_reviews_provenance: independent live review lease required'
        using errcode = 'check_violation';
    end if;
  end if;
  -- A caller cannot backdate a refusal or move an approval beyond a subsequent refusal.
  new.created_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function public.review_astra_reviews_provenance() from public;
create trigger review_astra_reviews_provenance before insert on public.review_astra_reviews
  for each row execute function public.review_astra_reviews_provenance();

create or replace function public.review_decisions_decider_and_mark()
  returns trigger
  language plpgsql
  security invoker
  set search_path = pg_catalog, public
as $$
begin
  -- A row outside the caller's business is the restrictive policy's to refuse, not this one's.
  if new.business_id is distinct from (select public.app_business_id()) then
    return new;
  end if;
  perform 1 from public.reviews where business_id = new.business_id and id = new.review_id for update;
  if not exists (select 1 from public.actors a
                  where a.business_id = new.business_id and a.id = new.decided_by_actor_id
                    and a.kind = 'person' and a.person_id = new.decided_by_person_id) then
    raise exception 'review_decisions_decider_and_mark: a person decides as themselves'
      using errcode = 'check_violation';
  end if;
  if not new.single_operator_self_approval then
    return new;
  end if;
  if not exists (select 1 from public.business_settings
                  where business_id = new.business_id and key = 'single_operator_mode'
                    and value = 'true'::jsonb) then
    raise exception 'review_decisions_decider_and_mark: single_operator_mode is off'
      using errcode = 'check_violation';
  end if;
  if not exists (
    select 1 from public.review_astra_reviews r
      join public.delegations d on d.business_id = r.business_id and d.id = r.delegation_id
      where r.business_id = new.business_id and r.revision_id = new.revision_id
        and r.digest = new.digest and d.revoked_at is null and r.verdict = 'approve'
        and not exists (
          select 1 from public.review_astra_reviews later
            where later.business_id = r.business_id and later.revision_id = r.revision_id
              and later.digest = r.digest and later.verdict = 'changes_requested'
              and (later.created_at, later.id) > (r.created_at, r.id)
        )
      for share of d
  ) then
    raise exception 'review_decisions_decider_and_mark: no approving Astra review of this digest'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
