-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261208020000 client records (#2642, spec #2641; roadmap#980 answers 1 and 4).
--
-- A client's facts live in a record of the `agency` preset's `client` type
-- that shares the client's id (CS-7.7, RC-1). The `clients` row stays the
-- identity and authority anchor: grants name it, privacy and archive sit on
-- it, and a task's client link points at it. The record holds the facts as
-- field values, so another business's preset carries other fields with no
-- schema change. Every field lives in `data` (no slot): the free slots carry
-- no index, and no view filters or sorts these fields yet (R-CRM-4's index
-- migration rides the first one that does).
--
-- Three parts:
--   1. `client_record_type()` installs the type and its field rows in the
--      session's business, once, and answers the type's id (null for a null
--      business, writing nothing). The field list is the one
--      `packages/core-records/src/clients/client-fields.ts` describes, and
--      `tests/records/client-record-fields.test.ts` holds the two alike.
--   2. A trigger makes each new client's record in the transaction that makes
--      the client, so no path that writes a client leaves one without its
--      record (`record.create`, `client.create`, a seed or a fixture alike).
--   3. `record_field_changes`: every changed field's old and new value, by
--      whom and when, written by `record.update` beside its audit event and
--      never updated or deleted. The audit chain keeps names only (P20); the
--      values a person may read back live here, in the record's business.

-- ---------------------------------------------------------------------------
-- 1. The client type and its fields.
-- ---------------------------------------------------------------------------

create function public.client_record_type(p_business uuid)
  returns uuid
  language plpgsql
  set search_path = pg_catalog, public
as $$
declare
  type_id uuid;
begin
  if p_business is null then
    return null;
  end if;
  insert into public.record_types (business_id, id, key, name, origin, retention_class)
  values (p_business, gen_random_uuid(), 'client', 'Client', 'preset', 'work')
  on conflict (business_id, key) do nothing;

  select t.id into strict type_id
    from public.record_types t
   where t.business_id = p_business and t.key = 'client';

  insert into public.field_defs
    (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
     owning_operation, escalating_operation, visibility_class, searchable,
     unique_value, origin)
  select p_business, gen_random_uuid(), type_id, f.key, f.label, f.value_type, null,
         'generic', null, null, 'internal', false, false, 'preset'
    from (values
      ('trading_name', 'Trading name', 'text'),
      ('legal_name', 'Legal name', 'text'),
      ('abn', 'ABN', 'text'),
      ('industry', 'Industry', 'text'),
      ('address', 'Address', 'text'),
      ('website', 'Website', 'text'),
      ('phone', 'Phone', 'text'),
      ('billing_email', 'Billing email', 'text'),
      ('client_type', 'Type', 'text'),
      ('package', 'Package', 'text'),
      ('client_since', 'Client since', 'timestamptz'),
      ('onboarded', 'Onboarded', 'timestamptz'),
      ('owner', 'Owner', 'uuid'),
      ('tier', 'Tier', 'text'),
      ('lifecycle', 'Lifecycle', 'text'),
      ('source', 'Source', 'text'),
      ('monthly_value', 'Monthly value', 'numeric')
    ) as f (key, label, value_type)
  on conflict (business_id, record_type_id, key) do nothing;

  return type_id;
end;
$$;

revoke execute on function public.client_record_type(uuid) from public;
grant execute on function public.client_record_type(uuid) to ops_astro_app;

-- ---------------------------------------------------------------------------
-- 2. Every client has its record, from the moment it exists.
-- ---------------------------------------------------------------------------

create function public.client_record_made()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, public
as $$
begin
  insert into public.records (business_id, id, record_type_id, data)
  values (new.business_id, new.id, public.client_record_type(new.business_id), '{}'::jsonb);
  return null;
end;
$$;

revoke execute on function public.client_record_made() from public;

create trigger clients_record_made
  after insert on public.clients
  for each row execute function public.client_record_made();

-- The installed businesses: the type for each, then a record for every client
-- made before this migration, sharing its id.
select public.client_record_type(b.id) from public.businesses b order by b.id;

insert into public.records (business_id, id, record_type_id, data)
select c.business_id, c.id, t.id, '{}'::jsonb
  from public.clients c
  join public.record_types t on t.business_id = c.business_id and t.key = 'client'
 where not exists (select 1 from public.records r where r.id = c.id);

-- ---------------------------------------------------------------------------
-- 3. Each changed field's old and new value.
-- ---------------------------------------------------------------------------

-- One row per field a `record.update` changed. `operation_id` is the
-- command's, so a row joins the applied audit event that names the same
-- record and operation. `old_value` is null for a field set for the first
-- time and `new_value` null for a field cleared. Append only: the application
-- may insert and read, never change or remove a row.
create table public.record_field_changes (
  business_id  uuid        not null,
  id           uuid        not null default gen_random_uuid(),
  record_id    uuid        not null,
  field_key    text        not null,
  old_value    jsonb,
  new_value    jsonb,
  revision     bigint      not null,
  actor_id     uuid        not null,
  operation_id text        not null,
  changed_at   timestamptz not null default now(),
  constraint record_field_changes_pkey primary key (id),
  constraint record_field_changes_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint record_field_changes_record_fkey foreign key (business_id, record_id)
    references public.records (business_id, id),
  constraint record_field_changes_actor_fkey foreign key (business_id, actor_id)
    references public.actors (business_id, id),
  constraint record_field_changes_key_shape check (field_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  constraint record_field_changes_changed check (old_value is distinct from new_value),
  constraint record_field_changes_one_per_field unique (business_id, record_id, revision, field_key)
);

create index record_field_changes_record_idx
  on public.record_field_changes (business_id, record_id, field_key, changed_at desc);

alter table public.record_field_changes enable row level security;
alter table public.record_field_changes force row level security;

create policy tenancy_record_field_changes on public.record_field_changes
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_record_field_changes on public.record_field_changes
  as permissive
  for all
  using (true)
  with check (true);

grant select, insert on public.record_field_changes to ops_astro_app;

-- The applied event of each `record.update` names the client fields it
-- changed, never a value, in the hashed chain (S2650-2): `record.update` joins
-- the commands whose applied events may carry `field_changes`. The list is
-- otherwise the one migration 20261011195828 wrote; no event is rewritten.
alter table public.audit_events drop constraint audit_events_field_changes_supported;

alter table public.audit_events add constraint audit_events_field_changes_supported
check (field_changes is null or (
  outcome = 'applied'
  and command in (
    'task.update',
    'task.assign',
    'task.set_stage',
    'task.set_party',
    'task.set_scores',
    'task.set_adhoc',
    'task.set_category',
    'task.triage',
    'task.set_audience',
    'map.scope',
    'task.start',
    'task.complete',
    'task.reopen',
    'task.cancel',
    'task.restart',
    'task.set_state',
    'task.move',
    'task.reparent',
    'task.rank',
    'task.set_type',
    'task.claim',
    'task.set_blocking',
    'task.resolve',
    'task.close_out_of_scope',
    'task.restore',
    'record.update'
  )
  and public.audit_field_changes_valid(field_changes)
));
