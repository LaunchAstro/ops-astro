-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- A gate decision is written only through `public.record_gate_decision` (#681,
-- its first part). Protected: authority, approval gate.
--
-- The application role inserted decisions itself, and pickup and `take_lease`
-- rest on those rows. Now one definer writes them, as `take_lease` writes
-- leases, and the application role's insert is taken back.
--
-- It takes the signed v3 payload (`decisionPayload`, signing.ts), its digest,
-- its signature and the chain hash, and answers the decision's id. Every other
-- column is read from the payload, and the row must say exactly what the
-- payload says, at this transaction's now().
--
-- It inserts, then judges in one later statement. The insert is what waits: on
-- its unique indexes, on the rows its foreign keys name and on the membership
-- the owner stamp reads (20261019072449). So the judgement follows every wait,
-- on a snapshot of its own, which only read committed gives; any other
-- isolation is refused. A refusal raises, and the row goes with it. It asks:
--   * the gate is pending, unexpired by the clock, and on this version,
--     lineage and round; the version and lineage are live; the task is not in
--     the trash;
--   * the actor is that person's own active actor, and one of the two holds
--     live `decide` on the task, or across the business once it is escalated;
--   * `seq` and `prev` follow the chain's head.
--
-- It takes no lock of its own: `decide` holds the chain, the task, the lineage,
-- the gate and the grants. A null argument answers null.
--
-- What it does not close: the database is told who is signed in and cannot
-- check a signature, and the application role still writes delegations, grants
-- and actors. Those are the parts of #681 after this one.
--
-- Going back is a forward migration granting the insert again.

-- The role is the cluster's, shared by every database on it: made with every
-- attribute said out loud, altered only when one made earlier differs.
do $$ begin
  create role ops_astro_decision_path nologin nosuperuser nocreatedb nocreaterole noreplication
    nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'ops_astro_decision_path'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
           or rolbypassrls)) then
    alter role ops_astro_decision_path nologin nosuperuser nocreatedb nocreaterole noreplication
      nobypassrls;
  end if;
end $$;

revoke all on all tables in schema public from ops_astro_decision_path;
grant usage on schema public to ops_astro_decision_path;
grant execute on function public.app_business_id() to ops_astro_decision_path;
grant select on public.gates, public.planned_runs, public.proposal_versions,
  public.proposal_lineages, public.records, public.actors, public.grants,
  public.gate_decisions, public.memberships
  to ops_astro_decision_path;
grant insert on public.gate_decisions to ops_astro_decision_path;
-- The owner stamp reads the decider's membership `for share` as the inserting
-- role, and Postgres asks an update privilege for that. No statement of the
-- function's writes the column.
grant update (joined_at) on public.memberships to ops_astro_decision_path;

create function public.record_gate_decision(
  payload jsonb,
  payload_digest text,
  signature text,
  hash text
) returns uuid
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
as $$
declare
  business constant uuid := public.app_business_id();
  written record;
  judged_at timestamptz;
  judged record;
begin
  if payload is null or payload_digest is null or signature is null or hash is null then
    return null;
  end if;
  if business is null then
    raise exception 'decisions: a decision is recorded in the caller''s own business'
      using errcode = 'insufficient_privilege';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'decisions: a decision is recorded only at read committed'
      using errcode = 'check_violation';
  end if;

  insert into public.gate_decisions
    (business_id, id, gate_id, version_id, lineage_id, seq, decision, round,
     decided_by_person_id, decided_by_actor_id, payload, payload_digest,
     evidence_digest, signing_key_id, signature, prev_hash, hash, decided_at)
  values
    (business, (payload ->> 'id')::uuid, (payload ->> 'gate')::uuid,
     (payload ->> 'version')::uuid, (payload ->> 'lineage')::uuid, (payload ->> 'seq')::bigint,
     payload ->> 'decision', (payload ->> 'round')::integer, (payload ->> 'by')::uuid,
     (payload ->> 'actor')::uuid, payload, payload_digest, payload ->> 'evidence',
     payload ->> 'key', signature, payload ->> 'prev', hash, now())
  returning * into written;

  -- The v3 payload's keys, no more and no fewer, each spelt as the row spells it.
  if jsonb_typeof(payload -> 'note') is distinct from 'string'
     or payload <> jsonb_build_object(
          'link', 3, 'id', written.id, 'seq', written.seq, 'prev', written.prev_hash,
          'gate', written.gate_id, 'version', written.version_id, 'lineage', written.lineage_id,
          'round', written.round, 'decision', written.decision,
          'by', written.decided_by_person_id, 'actor', written.decided_by_actor_id,
          'decidedAt', to_char(written.decided_at at time zone 'UTC',
                               'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'note', payload -> 'note', 'evidence', written.evidence_digest,
          'key', written.signing_key_id) then
    raise exception 'decisions: the payload does not say what the row says'
      using errcode = 'check_violation';
  end if;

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
  ), undecided as (
    -- Read through the row: a database upgraded only part of the way has no
    -- `escalated_at` yet, and a gate there was never escalated.
    select run.task_id, (to_jsonb(g) ->> 'escalated_at') is not null as escalated
      from public.gates g
      join public.planned_runs run on run.business_id = g.business_id and run.id = g.run_id
      join public.proposal_versions ver
        on ver.business_id = g.business_id and ver.id = g.version_id
      join public.proposal_lineages lin
        on lin.business_id = g.business_id and lin.id = g.lineage_id
      join public.records task on task.business_id = run.business_id and task.id = run.task_id
     where g.business_id = business and g.id = written.gate_id
       and g.state = 'pending' and g.expires_at > judged_at
       and g.version_id = written.version_id and g.lineage_id = written.lineage_id
       and g.round = written.round
       and ver.superseded_at is null and lin.state = 'live' and task.deleted_at is null
  ), head as (
    select d.seq, d.hash
      from public.gate_decisions d
     where d.business_id = business and d.id <> written.id
     order by d.seq desc
     limit 1
  )
  select exists (select 1 from undecided) as is_open,
         written.seq = coalesce((select h.seq from head h), 0) + 1
           and written.prev_hash = coalesce((select h.hash from head h), repeat('0', 64)) as follows,
         exists (
           select 1
             from undecided u
             join public.actors a
               on a.business_id = business and a.id = written.decided_by_actor_id
              and a.kind = 'person' and a.active and a.person_id = written.decided_by_person_id
             join effective e on e.collection = 'task' and e.action = 'decide'
              and ((e.subject_kind = 'person' and e.subject_id = a.person_id)
                   or (e.subject_kind = 'actor' and e.subject_id = a.id))
              and (e.scope_kind = 'business'
                   or (not u.escalated and e.scope_kind = 'record' and e.scope_id = u.task_id))
         ) as covered
    into judged;

  if judged.is_open is not true then
    raise exception 'decisions: the gate is not open to this decision'
      using errcode = 'check_violation';
  end if;
  if judged.follows is not true then
    raise exception 'decisions: the decision does not follow the chain'
      using errcode = 'check_violation';
  end if;
  if judged.covered is not true then
    raise exception 'decisions: the decider''s authority does not cover this gate'
      using errcode = 'insufficient_privilege';
  end if;
  return written.id;
end;
$$;

-- Every grant and revoke on it is made while the migrator owns it: a migrating
-- login that is no superuser may not make one after the new owner takes it.
revoke all on function public.record_gate_decision(jsonb, text, text, text) from public;
grant execute on function public.record_gate_decision(jsonb, text, text, text) to ops_astro_app;

-- A hosted project may grant its API roles execute on a new function (#2657).
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function public.record_gate_decision(jsonb, text, text, text) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function public.record_gate_decision(jsonb, text, text, text) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function public.record_gate_decision(jsonb, text, text, text) from service_role;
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
    grant ops_astro_decision_path to current_user with set true, inherit false;
  end if;
  grant create on schema public to ops_astro_decision_path;
  alter function public.record_gate_decision(jsonb, text, text, text)
    owner to ops_astro_decision_path;
  revoke create on schema public from ops_astro_decision_path;
  if not superuser then
    revoke ops_astro_decision_path from current_user granted by current_user;
  end if;
end $$;

revoke insert on public.gate_decisions from ops_astro_app;

-- The run stops if the application can still write a decision itself, or if any
-- role can act as the path's, or the path's as another.
do $$ begin
  if pg_catalog.has_table_privilege('ops_astro_app', 'public.gate_decisions',
       'insert, update, delete, truncate')
     or pg_catalog.has_any_column_privilege('ops_astro_app', 'public.gate_decisions',
       'insert, update') then
    raise exception 'ops_astro_app can still write public.gate_decisions'
      using errcode = 'insufficient_privilege';
  end if;
  if exists (select from pg_catalog.pg_auth_members m
              where m.member = 'ops_astro_decision_path'::pg_catalog.regrole
                 or (m.roleid = 'ops_astro_decision_path'::pg_catalog.regrole
                     and (m.inherit_option or m.set_option))) then
    raise exception 'ops_astro_decision_path is a member of a role, or a role can act as it'
      using errcode = 'insufficient_privilege';
  end if;
end $$;
