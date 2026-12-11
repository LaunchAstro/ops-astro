-- SPDX-License-Identifier: AGPL-3.0-only
-- Reference identity and ownership stay fixed. Only notes and upload state change.
create table public.client_references (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  client_id uuid not null,
  uploaded_by_person_id uuid not null,
  uploaded_by_actor_id uuid not null,
  original_name text not null check (length(btrim(original_name)) between 1 and 255),
  declared_type text not null check (length(declared_type) between 1 and 200),
  declared_bytes bigint not null check (declared_bytes between 1 and 26214400),
  declared_digest text not null check (declared_digest ~ '^sha256:[0-9a-f]{64}$'),
  object_id uuid not null default gen_random_uuid(),
  object_key text not null,
  upload_id text,
  part_bytes integer not null check (part_bytes > 0),
  kind text not null default 'other' check (kind in ('writing', 'visual', 'brand_asset', 'other')),
  direction text not null default 'unsure' check (direction in ('keep', 'partly', 'move_away', 'unsure')),
  current_fit text not null default 'unsure' check (current_fit in ('current', 'dated', 'moved_on', 'unsure')),
  likes text not null default '' check (length(likes) <= 10000),
  dislikes text not null default '' check (length(dislikes) <= 10000),
  desired_changes text not null default '' check (length(desired_changes) <= 10000),
  status text not null default 'pending' check (status in ('pending', 'ready')),
  scan_engine text,
  scanned_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (id),
  unique (business_id, id),
  unique (business_id, object_id),
  foreign key (business_id, business_id) references public.businesses (business_id, id),
  foreign key (business_id, client_id) references public.clients (business_id, id),
  foreign key (business_id, uploaded_by_person_id) references public.people (business_id, id),
  foreign key (business_id, uploaded_by_actor_id) references public.actors (business_id, id),
  check (object_key = business_id::text || '/' || client_id::text || '/' || id::text || '/' || object_id::text),
  check ((status = 'pending' and scan_engine is null and scanned_at is null) or
         (status = 'ready' and scan_engine is not null and scanned_at is not null))
);

create index client_references_owner_idx
  on public.client_references (business_id, client_id, uploaded_by_person_id, created_at);
create index client_references_pending_idx
  on public.client_references (business_id, client_id) where status = 'pending';

alter table public.client_references enable row level security;
alter table public.client_references force row level security;
create policy tenancy_client_references on public.client_references as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_client_references on public.client_references as permissive for all
  using (true) with check (true);

grant select, insert, delete on public.client_references to ops_astro_app;
grant update (upload_id, kind, direction, current_fit, likes, dislikes, desired_changes,
              status, scan_engine, scanned_at, updated_at)
  on public.client_references to ops_astro_app;
