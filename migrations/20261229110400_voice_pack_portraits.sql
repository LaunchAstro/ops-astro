-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261229110400 the portrait of a finished voice pack (#4210, spec #2711).
--
-- When a client's voice pack is finished, the team writes a one-page portrait of the brand from
-- the client's own answers (`voice_pack.portrait`; `packages/core-records/src/voice/portraits.ts`).
-- It is no part of the pack, which never changes: it is written after it, and may be written again.
--
-- Each is a new row and the latest stands; the application role may select and insert only. That
-- the pack is finished, and that every quote is the client's, is asked before the insert.
--
-- It is its client's alone, gone with its pack and its client's record as every voice pack row is.

create table public.voice_pack_portraits (
  business_id         uuid        not null,
  id                  uuid        not null default gen_random_uuid(),
  client_id           uuid        not null,
  pack_id             uuid        not null,
  body                text        not null,
  written_by_actor_id uuid        not null,
  operation_id        text        not null,
  written_at          timestamptz not null default clock_timestamp(),
  constraint voice_pack_portraits_pkey primary key (id),
  constraint voice_pack_portraits_tenant_id_key unique (business_id, id),
  constraint voice_pack_portraits_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint voice_pack_portraits_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade,
  constraint voice_pack_portraits_pack_fkey foreign key (business_id, client_id, pack_id)
    references public.brand_voice_packs (business_id, client_id, id) on delete cascade,
  constraint voice_pack_portraits_actor_fkey foreign key (business_id, written_by_actor_id)
    references public.actors (business_id, id),
  constraint voice_pack_portraits_body_bounded check (char_length(body) between 1 and 20000)
);

create index voice_pack_portraits_pack_idx
  on public.voice_pack_portraits (business_id, client_id, pack_id, written_at desc);

alter table public.voice_pack_portraits enable row level security;
alter table public.voice_pack_portraits force row level security;

create policy tenancy_voice_pack_portraits on public.voice_pack_portraits
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_voice_pack_portraits on public.voice_pack_portraits
  as permissive
  for all
  using (true)
  with check (true);

-- Written once and read; never changed or removed.
grant select, insert on public.voice_pack_portraits to ops_astro_app;
