-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261228013000 the site runner's own role (#1966).
-- The site runner (docs/local/SITE-RUNNER.md) runs outside the hosted API and
-- opens the database itself. Its login was a member of the application group.
-- It now takes `ops_astro_site_runner`, which is a member of nothing and holds
-- the columns the runner's own statements name, and no others:
--   * It reads a correction, its proposal and its receipts, the site it is
--     bound to, the lease and the standing of the person behind it, and which
--     pages a review waits on. Of a record it reads where it belongs and never
--     its data; of a delegation, never the credential's digest.
--   * It writes a correction's progress, its proposal, its receipts and the
--     register's entry of a publish. It cannot write who decided a correction,
--     or which version was decided.
--   * `for share` needs the UPDATE privilege on one column. That column is
--     `business_id`, which the tenancy policy lets nobody change.
--
-- Which businesses it serves is kept in `ops.site_runner_businesses`, which
-- only the owner writes. The tenancy policy holds every role to the business a
-- transaction names; the policies below hold this role, and no other, to the
-- businesses it serves as well. They are restrictive, so they can only take
-- away, and with no row in the table the role sees nothing.

do $$ begin
  create role ops_astro_site_runner nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'ops_astro_site_runner' and (rolcanlogin
      or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
    alter role ops_astro_site_runner nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end $$;

revoke all on all tables in schema public from ops_astro_site_runner;
revoke all on all tables in schema ops from ops_astro_site_runner;
revoke all on all functions in schema public from ops_astro_site_runner;
revoke all on all functions in schema ops from ops_astro_site_runner;

create table ops.site_runner_businesses (
  business_id uuid not null,
  added_at    timestamptz not null default now(),
  constraint site_runner_businesses_pkey primary key (business_id),
  constraint site_runner_businesses_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id)
);
revoke all on ops.site_runner_businesses from public;
comment on table ops.site_runner_businesses is
  'The businesses the site runner serves (#1966). The owner writes it; no role but the backup''s reads it.';

-- Whether the site runner serves `business`. It answers yes or no and names none.
create function ops.site_runner_serves(business uuid) returns boolean
  language sql stable security definer
  set search_path = pg_catalog
as $$
  select exists (select 1 from ops.site_runner_businesses s where s.business_id = business)
$$;
revoke execute on function ops.site_runner_serves(uuid) from public;

-- Whether a carry onto `revision` is due (`carryDueOnto`,
-- packages/core-records/src/review/carries.ts): it has landed at every width
-- and a pin on an earlier revision of its review is not carried onto it yet.
-- That question reads the comments of a review's task, which the runner may
-- not, so it is asked here and answered yes or no. It is asked of the business
-- the transaction names, and only while the runner serves that business.
create function ops.site_runner_carry_due(revision uuid) returns boolean
  language sql stable security definer
  set search_path = pg_catalog
as $$
  select ops.site_runner_serves(public.app_business_id()) and exists (
    select 1
      from public.review_revisions onto
      join public.reviews review
        on review.business_id = onto.business_id and review.id = onto.review_id
      join public.review_revisions earlier
        on earlier.business_id = onto.business_id and earlier.review_id = onto.review_id
       and earlier.number < onto.number
      join public.records pin
        on pin.business_id = onto.business_id and pin.deleted_at is null
       and pin.data ->> 'task' = review.task_id::text
       and pin.data -> 'anchor' ->> 'source' = earlier.id::text
      join public.record_types kind
        on kind.business_id = pin.business_id and kind.id = pin.record_type_id
       and kind.key = 'task_comment'
     where onto.business_id = public.app_business_id() and onto.id = revision
       and (select count(distinct landed.width) from public.review_captures landed
             where landed.business_id = onto.business_id and landed.revision_id = onto.id
               and landed.state = 'landed' and landed.width in (1480, 390)) = 2
       and not exists (select 1 from public.review_pin_carries carried
             where carried.business_id = onto.business_id and carried.comment_id = pin.id
               and carried.to_revision_id = onto.id))
$$;
revoke execute on function ops.site_runner_carry_due(uuid) from public;

grant usage on schema public, ops to ops_astro_site_runner;
grant execute on function public.app_business_id() to ops_astro_site_runner;
grant execute on function ops.site_runner_serves(uuid) to ops_astro_site_runner;
grant execute on function ops.site_runner_carry_due(uuid) to ops_astro_site_runner;

-- The correction and what the runner writes of it.
grant select on public.live_corrections to ops_astro_site_runner;
grant update (state, revision, updated_at, pre_image_digest, base_revision, version_id,
  version_digest, located_at, verified_at, locate_code, next_check_at, check_failures)
  on public.live_corrections to ops_astro_site_runner;
grant select on public.live_correction_proposals to ops_astro_site_runner;
grant insert (business_id, correction_id, seam_branch, base_revision, pre_image_blob, lease_id,
  fence), update (state, head_commit, request_number, settled_at)
  on public.live_correction_proposals to ops_astro_site_runner;
grant select (business_id, id, correction_id, step, outcome, observations, created_at),
  insert (business_id, id, correction_id, lease_id, fence, step, outcome, observations)
  on public.live_correction_receipts to ops_astro_site_runner;
grant select (business_id, id, operation_id, command, actor_id, outcome, result, record_id,
  created_at),
  insert (business_id, id, operation_id, command, actor_id, payload_digest, outcome, result,
  record_id, revision)
  on public.operations to ops_astro_site_runner;

-- The site a correction is bound to.
grant select (business_id, holder, repository, default_branch, project), update (business_id)
  on public.party_sites to ops_astro_site_runner;
grant select (business_id, holder, page_url, path), update (business_id)
  on public.party_site_pages to ops_astro_site_runner;
grant select (business_id, id) on public.clients to ops_astro_site_runner;

-- The lease, and whether the person behind it still stands.
grant select (business_id, id, task_id, delegation_id, fence, holder_actor_id, state, expires_at),
  update (business_id)
  on public.leases to ops_astro_site_runner;
grant select (business_id, id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose,
  collections, actions, purpose_scope_kind, purpose_scope_id, expires_at, parent_delegation_id,
  revoked_at, settled_at, revocation_cause), update (business_id)
  on public.delegations to ops_astro_site_runner;
grant select, update (business_id) on public.grants to ops_astro_site_runner;
grant select (business_id, delegation_id) on public.task_launches to ops_astro_site_runner;
grant select (business_id, id, kind, person_id, active) on public.actors to ops_astro_site_runner;
grant select (business_id, person_id, role_key, active)
  on public.memberships to ops_astro_site_runner;
grant select (business_id, id, record_type_id, uuid_7, deleted_at)
  on public.records to ops_astro_site_runner;
grant select (business_id, id, key) on public.record_types to ops_astro_site_runner;

-- The pages a review waits on.
grant select (business_id, revision_id, state) on public.review_captures to ops_astro_site_runner;
grant select (business_id, id, review_id, created_at)
  on public.review_revisions to ops_astro_site_runner;
grant select (business_id, id, task_id, page_url, path, party_id)
  on public.reviews to ops_astro_site_runner;
grant select (review, pool_version) on ops.capture_pool_reviews to ops_astro_site_runner;

-- One policy a table, for this role alone.
do $$
declare
  reached text;
begin
  foreach reached in array array['live_corrections', 'live_correction_proposals',
    'live_correction_receipts', 'party_sites', 'party_site_pages', 'clients', 'leases',
    'delegations', 'grants', 'task_launches', 'actors', 'memberships', 'records', 'record_types',
    'review_captures', 'review_revisions', 'reviews']
  loop
    execute format('create policy %I on public.%I as restrictive for all '
      'to ops_astro_site_runner using (ops.site_runner_serves(business_id)) '
      'with check (ops.site_runner_serves(business_id))', 'site_runner_' || reached, reached);
  end loop;
end $$;

-- The register holds every command's answer; the runner reads its own and writes its own.
create policy site_runner_operations on public.operations as restrictive for all
  to ops_astro_site_runner
  using (ops.site_runner_serves(business_id) and command = 'site.publish')
  with check (ops.site_runner_serves(business_id) and command = 'site.publish');

comment on role ops_astro_site_runner is
  'The site runner''s role: the columns its own statements name, in the businesses '
  'ops.site_runner_businesses lists, under row security. No one logs in as it; its login is a '
  'member of it alone.';
