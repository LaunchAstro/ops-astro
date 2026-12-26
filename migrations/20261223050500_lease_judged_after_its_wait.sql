-- SPDX-License-Identifier: AGPL-3.0-only
--
-- `take_lease` judges a claim again after its insert (#1480). It read the
-- reservation, the approval and the claimant's authority, then inserted the
-- lease. Only the insert waits: on the lease's id, on the task's one live lease
-- and fence, and on the rows its foreign keys name. A claim parked there wrote
-- its lease on what was true before the wait.
--
-- It now judges, inserts, and judges again. No foreign key on `leases` is
-- deferrable, so every wait is over when the insert returns. A refusal by the
-- second judgement raises, and the lease goes with it.
--   * Both judgements are one statement, so each reads one snapshot, at one
--     clock reading taken just before it. The first refuses as before, with
--     the same codes in the same order.
--   * The second also asks that the reservation still names the run, task and
--     version the lease was written for, and does not count the lease just
--     written as an earlier use of its delegation.
--   * The expiry must be after the clock reading, and within 8 hours of now(),
--     the instant `acquired_at` stores.
--   * Only read committed gives the second judgement a fresh snapshot, so any
--     other isolation is refused.
--
-- It takes no new lock and changes no lock's order. Its owner, its grants, its
-- arguments and its search path stay as they are; no role, table or policy
-- changes. Protected: authority, approval gate.
--
-- What it does not close: the rows it reads are not held, so a change after
-- the second judgement does not undo the lease. Pickup holds them under its
-- own locks. The application role still writes the rows this trusts.

create or replace function public.take_lease(
  lease uuid,
  reservation uuid,
  delegation uuid,
  holder uuid,
  authorised_by uuid,
  expires timestamptz,
  collection_key text
) returns bigint
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
  judged_at timestamptz;
  judged record;
  written record;
  next_fence bigint;
begin
  if lease is null or reservation is null or holder is null or authorised_by is null
     or expires is null or collection_key is null then
    return null;
  end if;
  if business is null then
    raise exception 'leases: a lease is taken in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'leases: a lease is taken only at read committed'
      using errcode = 'check_violation';
  end if;

  -- The first pass judges before the insert, the second after its waits.
  for pass in 1..2 loop
    judged_at := clock_timestamp();
    with recursive effective as (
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
    ), claimable as (
      select run.id as run_id, run.task_id, res.version_id
        from public.reservations res
        join public.planned_runs run on run.business_id = res.business_id and run.id = res.run_id
        join public.proposal_versions ver
          on ver.business_id = res.business_id and ver.id = res.version_id
        join public.proposal_lineages lin
          on lin.business_id = run.business_id and lin.id = run.lineage_id
        join public.gates g on g.business_id = res.business_id and g.version_id = res.version_id
        join public.records task on task.business_id = run.business_id and task.id = run.task_id
       where res.business_id = business and res.id = reservation
         and res.state = 'held' and res.lease_id is null
         and g.state = 'approved' and lin.state = 'live' and ver.superseded_at is null
         and task.deleted_at is null
         and exists (select 1 from public.attempts att
                      where att.business_id = res.business_id and att.reservation_id = res.id
                        and att.state = 'reserved' and not att.dispatch_marker and not att.observed)
    ), approver as (
      select d.decided_by_person_id as person_id, d.decided_by_actor_id as actor_id
        from public.gate_decisions d
        join claimable w on w.version_id = d.version_id
       where d.business_id = business and d.decision = 'approve'
       order by d.seq desc
       limit 1
    ), claimant as (
      -- A person, as their own actor, under their own live write on this task.
      select a.person_id, a.id as actor_id, array['write'] as needed, true as on_task
        from public.actors a
       where delegation is null
         and a.business_id = business and a.id = holder and a.kind = 'person' and a.active
      union all
      -- An agent, under the approving person's business-wide grants.
      select d.delegate_person_id, y.actor_id, array['read', 'comment', 'write'], false
        from public.delegations d
        join approver y on y.actor_id = d.minted_by_actor_id
        join claimable w on w.task_id = d.purpose_scope_id
       where d.business_id = business and d.id = delegation
         and d.agent_actor_id = holder and d.delegate_person_id = authorised_by
         and exists (select 1 from public.actors x
                      where x.business_id = business and x.id = holder and x.active)
         and d.purpose_scope_kind = 'record'
         and collection_key = any (d.collections)
         and d.expires_at = expires and d.revoked_at is null and d.settled_at is null
         and not exists (select 1 from public.leases l
                          where l.business_id = d.business_id and l.delegation_id = d.id
                            and (pass = 1 or l.id <> lease))
    )
    -- A lease is on a task: grants under any other collection cover none.
    select w.run_id, w.task_id, w.version_id,
           collection_key = 'task' and exists (
             select 1
               from claimant c
               join approver y on y.person_id = authorised_by
              where c.person_id is not null
                and (select count(distinct e.action)
                       from effective e
                      where e.collection = collection_key and e.action = any (c.needed)
                        and ((e.subject_kind = 'person' and e.subject_id = c.person_id)
                             or (e.subject_kind = 'actor' and e.subject_id = c.actor_id))
                        and (e.scope_kind = 'business'
                             or (c.on_task and e.scope_kind = 'record'
                                 and e.scope_id = w.task_id))) = cardinality(c.needed)) as covered
      into judged
      from claimable w;

    if not found then
      raise exception 'leases: the reservation is not claimable' using errcode = 'check_violation';
    end if;
    if pass = 2 then
      if (judged.run_id, judged.task_id, judged.version_id)
         is distinct from (written.run_id, written.task_id, written.version_id) then
        raise exception 'leases: the reservation is not claimable'
          using errcode = 'check_violation';
      end if;
    end if;
    if expires <= judged_at or expires > now() + interval '8 hours' then
      raise exception 'leases: the expiry is outside a lease''s lifetime'
        using errcode = 'check_violation';
    end if;
    if judged.covered is not true then
      raise exception 'leases: the claimant''s authority does not cover this lease'
        using errcode = 'insufficient_privilege';
    end if;
    exit when pass = 2;

    written := judged;
    select coalesce(max(l.fence), 0) + 1 into next_fence
      from public.leases l
     where l.business_id = business and l.task_id = written.task_id;
    insert into public.leases
      (business_id, id, task_id, run_id, reservation_id, delegation_id, holder_actor_id,
       authorised_by_person_id, fence, expires_at)
    values (business, lease, written.task_id, written.run_id, reservation, delegation, holder,
            authorised_by, next_fence, expires);
  end loop;
  return next_fence;
end;
$$;
