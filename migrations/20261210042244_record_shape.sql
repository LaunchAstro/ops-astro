-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261210042244 record shape: a field's own properties on its definition,
-- choice options as rows, and the history of every shape change.
--
-- A field's kind (how it is drawn and checked), its place in its type's layout
-- and whether the record shows its history were code, held by key in
-- `packages/core-records/src/clients/client-fields.ts`. A field a person adds
-- has no code, so they move onto the definition, where the records engine and
-- the conformance set can read them for every field alike. Nothing here reads
-- or writes a record's values.
--
-- Five parts:
--   1. `field_defs` gains `kind`, `position` and `tracked`, and a third origin,
--      `business`, for a field a person added. A preset upgrade never touches a
--      `business` field, and one is always generic, internal, unsearchable and
--      not unique.
--   2. `record_types` gains `shape_revision`, which each applied shape change
--      raises by one, so a plan drafted against an older shape is refused.
--   3. `field_choices`: a choice field's options. A record stores the option's
--      key, never its label, so renaming an option rewrites no record. An
--      option is retired, never deleted, and keeps labelling the values that
--      hold it.
--   4. `shape_changes`: one row per applied shape change, append only.
--   5. The `agency` preset's client type carries the kind, place and tracked
--      mark of each of its seventeen fields, on the businesses installed
--      before this migration and on every business after it.
--
-- A correction to 20261208100000's header, which cannot change once applied:
-- it says the free slots carry no index. Every slot has had one since 0009.

-- ---------------------------------------------------------------------------
-- 1. A field's kind, place and tracked mark.
-- ---------------------------------------------------------------------------

-- Null kind means "drawn and checked by the value type", which is how a field
-- no preset describes (the task type's) is drawn today. Null position sorts
-- after every positioned field, by label.
alter table public.field_defs
  add column kind     text,
  add column position integer,
  add column tracked  boolean not null default false;

alter table public.field_defs
  add constraint field_defs_kind_known check (
    kind is null or kind in (
      'text', 'long_text', 'email', 'url', 'phone', 'abn', 'date', 'number', 'money',
      'flag', 'person', 'choice'
    )
  );

-- A kind is a way of drawing one value type, never a second type. A record's
-- value and its slot keep the value type, whatever the kind says.
alter table public.field_defs
  add constraint field_defs_kind_matches_value_type check (
    kind is null or
    (value_type = 'text' and kind in ('text', 'long_text', 'email', 'url', 'phone', 'abn', 'choice')) or
    (value_type = 'timestamptz' and kind = 'date') or
    (value_type = 'numeric' and kind in ('number', 'money')) or
    (value_type = 'boolean' and kind = 'flag') or
    (value_type = 'uuid' and kind = 'person')
  );

alter table public.field_defs drop constraint field_defs_origin_known;

alter table public.field_defs
  add constraint field_defs_origin_known check (origin in ('core', 'preset', 'business'));

-- A field a person added is plain data: edited directly, never shown outside
-- the business, and never searched or held unique, each of which is a later
-- decision with its own review.
alter table public.field_defs
  add constraint field_defs_business_field_is_plain check (
    origin <> 'business' or (
      write_mode = 'generic' and visibility_class = 'internal'
      and not searchable and not unique_value
    )
  );

-- A field's origin never changes: the plain rule above and "a preset upgrade
-- never touches a business field" both read it, so a field that could change
-- its origin could leave both behind. 0004's immutable columns, and origin.
drop trigger field_defs_immutable on public.field_defs;

create trigger field_defs_immutable
  before update on public.field_defs
  for each row
  execute function public.refuse_immutable_columns(
    'id', 'key', 'business_id', 'value_type', 'record_type_id', 'origin'
  );

-- What an option's foreign key names: the field and its kind together, so an
-- option can only point at a choice field, and a choice field holding options
-- cannot stop being one. The key leads with business_id, as every composite
-- key does.
alter table public.field_defs
  add constraint field_defs_tenant_id_kind_key unique (business_id, id, kind);

-- ---------------------------------------------------------------------------
-- 2. The shape revision.
-- ---------------------------------------------------------------------------

alter table public.record_types
  add column shape_revision bigint not null default 1,
  add constraint record_types_shape_revision_positive check (shape_revision >= 1);

-- A revision only rises, one at a time, so a plan drafted against an older
-- shape can never meet a revision that came back to its number.
create function public.record_types_shape_revision_steps()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, public
as $$
begin
  if new.shape_revision is distinct from old.shape_revision
     and new.shape_revision is distinct from old.shape_revision + 1 then
    raise exception 'SHAPE_REVISION_STEP: %.shape_revision rises by one at a time',
      tg_table_name
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.record_types_shape_revision_steps() from public;

create trigger record_types_shape_revision_steps
  before update on public.record_types
  for each row execute function public.record_types_shape_revision_steps();

-- ---------------------------------------------------------------------------
-- 3. Choice options.
-- ---------------------------------------------------------------------------

-- `field_kind` is always 'choice' (its check) and exists for the foreign key:
-- it is the half that refuses an option on a text, date or any other field,
-- in the schema, where a second entry point cannot forget it. The foreign
-- key's share lock on the field also orders an option insert against a
-- concurrent change of that field's kind.
create table public.field_choices (
  business_id         uuid        not null,
  id                  uuid        not null default gen_random_uuid(),
  field_def_id        uuid        not null,
  field_kind          text        not null default 'choice',
  key                 text        not null,
  label               text        not null,
  position            integer     not null,
  created_at          timestamptz not null default now(),
  retired_at          timestamptz,
  retired_by_actor_id uuid,
  constraint field_choices_pkey primary key (id),
  constraint field_choices_tenant_id_key unique (business_id, id),
  constraint field_choices_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint field_choices_field_fkey foreign key (business_id, field_def_id, field_kind)
    references public.field_defs (business_id, id, kind),
  constraint field_choices_retired_by_fkey foreign key (business_id, retired_by_actor_id)
    references public.actors (business_id, id),
  constraint field_choices_field_kind_is_choice check (field_kind = 'choice'),
  constraint field_choices_key_shape check (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  constraint field_choices_label_present check (length(btrim(label)) > 0),
  constraint field_choices_retirement_is_whole
    check ((retired_at is null) = (retired_by_actor_id is null)),
  constraint field_choices_one_key unique (business_id, field_def_id, key)
);

-- Live labels are unique per field, ignoring case and surrounding spaces. A
-- retired option frees its label for a new option with a new key.
create unique index field_choices_live_label_idx
  on public.field_choices (business_id, field_def_id, lower(btrim(label)))
  where retired_at is null;

create index field_choices_position_idx
  on public.field_choices (business_id, field_def_id, position);

alter table public.field_choices enable row level security;
alter table public.field_choices force row level security;

create policy tenancy_field_choices on public.field_choices
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_field_choices on public.field_choices
  as permissive
  for all
  using (true)
  with check (true);

-- Retired, never deleted: an old value still needs its option's label.
grant select, insert, update on public.field_choices to ops_astro_app;

-- An option's identity and key never change, so a stored key always names
-- the option it named when it was written.
create trigger field_choices_immutable
  before update on public.field_choices
  for each row
  execute function public.refuse_immutable_columns('id', 'business_id', 'field_def_id', 'key');

-- A retirement is final: the option stays retired, and who retired it and
-- when never change. Only its label and position may move after it.
create function public.field_choices_retirement_is_final()
  returns trigger
  language plpgsql
  set search_path = pg_catalog, public
as $$
begin
  if old.retired_at is not null
     and (new.retired_at is distinct from old.retired_at
          or new.retired_by_actor_id is distinct from old.retired_by_actor_id) then
    raise exception 'RETIREMENT_IS_FINAL: %.retired_at cannot change once set', tg_table_name
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.field_choices_retirement_is_final() from public;

create trigger field_choices_retirement_is_final
  before update on public.field_choices
  for each row execute function public.field_choices_retirement_is_final();

-- ---------------------------------------------------------------------------
-- 4. The shape history.
-- ---------------------------------------------------------------------------

-- One row per applied shape change: who, when, under which operation, the
-- revision it made and every action it applied. Append only: the application
-- may insert and read, never change or remove a row.
create table public.shape_changes (
  business_id    uuid        not null,
  id             uuid        not null default gen_random_uuid(),
  record_type_id uuid        not null,
  shape_revision bigint      not null,
  actor_id       uuid        not null,
  operation_id   text        not null,
  actions        jsonb       not null,
  applied_at     timestamptz not null default now(),
  constraint shape_changes_pkey primary key (id),
  constraint shape_changes_tenant_id_key unique (business_id, id),
  constraint shape_changes_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint shape_changes_record_type_fkey foreign key (business_id, record_type_id)
    references public.record_types (business_id, id),
  constraint shape_changes_actor_fkey foreign key (business_id, actor_id)
    references public.actors (business_id, id),
  -- A type starts at revision 1, so the first change makes revision 2.
  constraint shape_changes_revision_made check (shape_revision > 1),
  constraint shape_changes_actions_listed
    check (jsonb_typeof(actions) = 'array' and jsonb_array_length(actions) > 0),
  constraint shape_changes_one_per_revision unique (business_id, record_type_id, shape_revision)
);

alter table public.shape_changes enable row level security;
alter table public.shape_changes force row level security;

create policy tenancy_shape_changes on public.shape_changes
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_shape_changes on public.shape_changes
  as permissive
  for all
  using (true)
  with check (true);

grant select, insert on public.shape_changes to ops_astro_app;

-- ---------------------------------------------------------------------------
-- 5. The client type's seventeen fields.
-- ---------------------------------------------------------------------------

-- The businesses installed before this migration: each preset field of the
-- client type takes the kind, place and tracked mark `CLIENT_FIELDS` held.
-- Only a field still without a kind, of the value type the preset gave it, is
-- written, so a rerun changes nothing.
update public.field_defs f
   set kind = s.kind, position = s.position, tracked = s.tracked
  from public.record_types t,
       (values
         ('trading_name', 'text', 'text', 1, false),
         ('legal_name', 'text', 'text', 2, false),
         ('abn', 'text', 'abn', 3, false),
         ('industry', 'text', 'text', 4, false),
         ('address', 'text', 'long_text', 5, false),
         ('website', 'text', 'url', 6, false),
         ('phone', 'text', 'phone', 7, false),
         ('billing_email', 'text', 'email', 8, true),
         ('client_type', 'text', 'text', 9, false),
         ('package', 'text', 'text', 10, false),
         ('client_since', 'timestamptz', 'date', 11, false),
         ('onboarded', 'timestamptz', 'date', 12, false),
         ('owner', 'uuid', 'person', 13, true),
         ('tier', 'text', 'text', 14, false),
         ('lifecycle', 'text', 'text', 15, true),
         ('source', 'text', 'text', 16, false),
         ('monthly_value', 'numeric', 'money', 17, false)
       ) as s (key, value_type, kind, position, tracked)
 where t.business_id = f.business_id and t.id = f.record_type_id
   and t.key = 'client' and f.origin = 'preset'
   and f.key = s.key and f.value_type = s.value_type and f.kind is null;

-- Every business after it: the same install as 20261208100000's, writing the
-- three columns with each field.
create or replace function public.client_record_type(p_business uuid)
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
     unique_value, origin, kind, position, tracked)
  select p_business, gen_random_uuid(), type_id, f.key, f.label, f.value_type, null,
         'generic', null, null, 'internal', false, false, 'preset', f.kind, f.position,
         f.tracked
    from (values
      ('trading_name', 'Trading name', 'text', 'text', 1, false),
      ('legal_name', 'Legal name', 'text', 'text', 2, false),
      ('abn', 'ABN', 'text', 'abn', 3, false),
      ('industry', 'Industry', 'text', 'text', 4, false),
      ('address', 'Address', 'text', 'long_text', 5, false),
      ('website', 'Website', 'text', 'url', 6, false),
      ('phone', 'Phone', 'text', 'phone', 7, false),
      ('billing_email', 'Billing email', 'text', 'email', 8, true),
      ('client_type', 'Type', 'text', 'text', 9, false),
      ('package', 'Package', 'text', 'text', 10, false),
      ('client_since', 'Client since', 'timestamptz', 'date', 11, false),
      ('onboarded', 'Onboarded', 'timestamptz', 'date', 12, false),
      ('owner', 'Owner', 'uuid', 'person', 13, true),
      ('tier', 'Tier', 'text', 'text', 14, false),
      ('lifecycle', 'Lifecycle', 'text', 'text', 15, true),
      ('source', 'Source', 'text', 'text', 16, false),
      ('monthly_value', 'Monthly value', 'numeric', 'money', 17, false)
    ) as f (key, label, value_type, kind, position, tracked)
  on conflict (business_id, record_type_id, key) do nothing;

  return type_id;
end;
$$;
