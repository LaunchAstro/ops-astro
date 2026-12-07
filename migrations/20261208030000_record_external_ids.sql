-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261208030000 record external identifiers (#2643, spec #2641; CS-12.30,
-- RC-16; roadmap#980 answer 6).
--
-- An outside system's stable id for a record, kept on the record as source
-- system plus source id: the shape imports use (RC-16). The first is a
-- client's Xero ContactID, pasted by a person holding `billing:manage` through
-- `record.set_external_id`, the money mapping later invoice drafts follow.
-- Nothing here calls Xero: a pasted id is saved unverified (`verified_at`
-- null), and the Xero name check that may verify it waits for the connection
-- (#589).
--
-- Two rules the database holds, whatever path writes:
--   1. One id per record per system (the primary key).
--   2. One outside id maps to exactly one record of a business, per system
--      (`record_external_ids_source_key`, CS-12.30 "a database constraint").
--      Another business may hold the same id; it never sees this one.
--
-- `record_external_id_changes` keeps every set, replace and clear with its old
-- and new id, by whom and when, written in the command's transaction and never
-- updated or deleted. The audit chain keeps names only (P20); the values a
-- person may read back live here, in the record's business.
--
-- Both times are the clock's at the write (`clock_timestamp()`), which runs
-- under the client row's lock: a transaction that began first but reached the
-- client second still sorts second.
--
-- Both tables inherit 0001's four rules: `business_id` leading every key and
-- foreign key, row security enabled and forced, one restrictive tenancy policy
-- with a permissive baseline beside it, and an application role that owns
-- nothing.

create table public.record_external_ids (
  business_id      uuid        not null,
  record_id        uuid        not null,
  source_system    text        not null,
  source_id        text        not null,
  verified_at      timestamptz,
  set_by_actor_id  uuid        not null,
  set_at           timestamptz not null default clock_timestamp(),
  constraint record_external_ids_pkey primary key (business_id, record_id, source_system),
  constraint record_external_ids_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint record_external_ids_record_fkey foreign key (business_id, record_id)
    references public.records (business_id, id),
  constraint record_external_ids_actor_fkey foreign key (business_id, set_by_actor_id)
    references public.actors (business_id, id),
  constraint record_external_ids_system_known check (source_system in ('xero')),
  -- A Xero ContactID is a GUID, kept lower-cased so one id is one value.
  constraint record_external_ids_xero_guid check (
    source_system <> 'xero'
    or source_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  -- Nothing verifies an id until the Xero connection can read its name (#589).
  constraint record_external_ids_unverified check (verified_at is null)
);

create unique index record_external_ids_source_key
  on public.record_external_ids (business_id, source_system, source_id);

alter table public.record_external_ids enable row level security;
alter table public.record_external_ids force row level security;

create policy tenancy_record_external_ids on public.record_external_ids
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_record_external_ids on public.record_external_ids
  as permissive
  for all
  using (true)
  with check (true);

grant select, insert, update, delete on public.record_external_ids to ops_astro_app;

create table public.record_external_id_changes (
  business_id      uuid        not null,
  id               uuid        not null default gen_random_uuid(),
  record_id        uuid        not null,
  source_system    text        not null,
  old_source_id    text,
  new_source_id    text,
  operation_id     uuid        not null,
  changed_by_actor_id uuid     not null,
  changed_at       timestamptz not null default clock_timestamp(),
  constraint record_external_id_changes_pkey primary key (id),
  constraint record_external_id_changes_tenant_id_key unique (business_id, id),
  constraint record_external_id_changes_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint record_external_id_changes_record_fkey foreign key (business_id, record_id)
    references public.records (business_id, id),
  constraint record_external_id_changes_actor_fkey foreign key (business_id, changed_by_actor_id)
    references public.actors (business_id, id),
  constraint record_external_id_changes_system_known check (source_system in ('xero')),
  constraint record_external_id_changes_changed check (old_source_id is distinct from new_source_id)
);

create index record_external_id_changes_by_record
  on public.record_external_id_changes (business_id, record_id, changed_at);

alter table public.record_external_id_changes enable row level security;
alter table public.record_external_id_changes force row level security;

create policy tenancy_record_external_id_changes on public.record_external_id_changes
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_record_external_id_changes on public.record_external_id_changes
  as permissive
  for all
  using (true)
  with check (true);

-- Kept, never rewritten: the application may add a change and read them.
grant select, insert on public.record_external_id_changes to ops_astro_app;
