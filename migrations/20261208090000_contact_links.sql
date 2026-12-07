-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261208090000 contact links (#2644; R-CRM-4, CS-7.10, CS-7.11, RC-2).
--
-- A protected records-engine change (domain model): merged only on the domain
-- model's green conformance proof and Nathan's acceptance (register 37, Q3).
--
-- A contact is a person linked to a client. The relation lives on the record
-- link, as the roadmap puts it: the link carries the person's role at the
-- client, the period it held (started, ended) and the main-contact mark, so a
-- contact needs no slot (R-CRM-4 census: "Contact link: 0 slots"). Four rules
-- are the schema's, not a command's, so every entry point keeps them:
--
--   1. One live main contact per client at most. Two people made main at once
--      meet on the partial unique index; the second is refused.
--   2. Remove ends a link and never deletes it (CR-24, deactivate never
--      delete). An ended link names who ended it, is never main, and never
--      changes again. It frees its edge, so a removed contact can be added
--      back as a new link while the old one stays as history.
--   3. A link's ends, its type and when it started never move.
--   4. Only a contact link ends, so no existing reader of another link type
--      meets an ended link.
--
-- An email or phone on a person is retired as an observation rather than
-- overwritten or deleted (CS-7.10, RC-2): the retired row stays, so past mail
-- from that address still matches the person. Retiring names who did it.
--
-- The `person` record type, sharing the `people` row's id, carries the person
-- card's configurable lines. `installTaskSpine` writes it for a new business
-- (`packages/core-records/src/people/person-type.ts`); this migration writes it
-- for every business installed before it, as the team conversation migration
-- did. The name stays on the `people` row; email and phone stay identifiers.

-- ---------------------------------------------------------------------------
-- Link attributes.
-- ---------------------------------------------------------------------------

alter table public.record_links
  add column role              text,
  add column started_at        timestamptz,
  add column ended_at          timestamptz,
  add column ended_by_actor_id uuid,
  add column is_main           boolean not null default false;

-- A link made before today started when it was made.
update public.record_links set started_at = created_at where started_at is null;

alter table public.record_links
  alter column started_at set default now(),
  alter column started_at set not null,
  add constraint record_links_ended_by_fkey foreign key (business_id, ended_by_actor_id)
    references public.actors (business_id, id),
  add constraint record_links_role_present
    check (role is null or (length(btrim(role)) between 1 and 80)),
  add constraint record_links_end_is_whole
    check ((ended_at is null) = (ended_by_actor_id is null)),
  add constraint record_links_period_order
    check (ended_at is null or ended_at >= started_at),
  add constraint record_links_main_is_live
    check (not (is_main and ended_at is not null)),
  -- Only a contact link ends. Every other reader of record_links (blocks,
  -- duplicated_from: the task reads, the map frontier and its stored
  -- functions) reads by link type and takes every link it finds as live, so
  -- a link of another type that could end would be read as still holding.
  -- A command that ends another type widens this check and, in the same
  -- change, makes each reader of that type skip ended links.
  add constraint record_links_only_contact_ends
    check (ended_at is null or link_type = 'contact');

-- The edge is unique among live links only: an ended link is history and
-- frees its edge. Every existing link is live, so nothing that held before
-- stops holding.
drop index public.record_links_edge_idx;
create unique index record_links_edge_idx
  on public.record_links (business_id, link_type, from_record_id, to_record_id)
  where ended_at is null;

-- One live main per record and link type: for a contact, one per client.
create unique index record_links_one_main_idx
  on public.record_links (business_id, link_type, from_record_id)
  where is_main;

create index record_links_ended_by_idx
  on public.record_links (business_id, ended_by_actor_id)
  where ended_by_actor_id is not null;

create trigger record_links_immutable
  before update on public.record_links
  for each row
  execute function public.refuse_immutable_columns(
    'id', 'business_id', 'link_type', 'from_record_id', 'to_record_id', 'created_at', 'started_at');

-- An ended link is history: nothing on it changes again, so it is never
-- reopened, re-roled or made main.
create function public.record_links_ended_is_final() returns trigger
  language plpgsql
  as $$
  begin
    if old.ended_at is not null and to_jsonb(new) is distinct from to_jsonb(old) then
      raise exception 'record_links_ended_is_final: link % ended at % and cannot change',
        old.id, old.ended_at
        using errcode = 'restrict_violation';
    end if;
    return new;
  end;
  $$;

revoke execute on function public.record_links_ended_is_final() from public;

create trigger record_links_ended_is_final
  before update on public.record_links
  for each row execute function public.record_links_ended_is_final();

-- ---------------------------------------------------------------------------
-- Retiring an identifier.
-- ---------------------------------------------------------------------------

alter table public.person_identifiers
  add column retired_at          timestamptz,
  add column retired_by_actor_id uuid,
  add constraint person_identifiers_retired_by_fkey foreign key (business_id, retired_by_actor_id)
    references public.actors (business_id, id),
  add constraint person_identifiers_retirement_is_whole
    check ((retired_at is null) = (retired_by_actor_id is null));

create index person_identifiers_retired_by_idx
  on public.person_identifiers (business_id, retired_by_actor_id)
  where retired_by_actor_id is not null;

-- ---------------------------------------------------------------------------
-- The person record type, on every installed business.
-- ---------------------------------------------------------------------------

insert into public.record_types (business_id, id, key, name, origin, retention_class)
select t.business_id, gen_random_uuid(), 'person', 'Person', 'core', 'work'
  from public.record_types t
 where t.key = 'task'
   and not exists (
     select 1 from public.record_types p
      where p.business_id = t.business_id and p.key = 'person'
   );

-- The rows `PERSON_FIELDS` names, in `data`: shown, never filtered (R-CRM-4).
insert into public.field_defs
  (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
   owning_operation, escalating_operation, visibility_class, searchable,
   unique_value, origin)
select t.business_id, gen_random_uuid(), t.id, f.key, f.label, 'text', null, 'generic',
       null, null, 'internal', false, false, 'core'
  from public.record_types t
 cross join (values
   ('job_title', 'Job title'),
   ('how_to_reach', 'How to reach them'),
   ('photo', 'Photo')
 ) as f (key, label)
 where t.key = 'person'
   and not exists (
     select 1 from public.field_defs d
      where d.business_id = t.business_id and d.record_type_id = t.id and d.key = f.key
   );
