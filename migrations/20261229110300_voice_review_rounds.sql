-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261229110300 a voice pack's refined rounds and its finish (#4209, spec #2711).
--
-- When all sixteen samples of a round are graded, the client may ask for a refined round, or
-- finish when every one sounds like them (`packages/core-records/src/voice/review-rounds.ts`).
--
-- **A request closes its round's review** and is written once a round. The round published for it
-- names it (`brand_voice_packs.request_id`), so a request with no such round is still open, and
-- one request is answered once. How many a client may make is the command's rule.
--
-- **A round of our own** (one made from the edited page in Docs, #4234) names no request: it
-- answers none and is not one of those the client may ask for.
--
-- **A finish is a row of its own,** written once and never taken back: a published pack never
-- changes. `finished_by` says whether the client's own login or the team wrote it.
--
-- Rows are only ever added, each its client's alone and gone with its client's record, as every
-- voice pack row is.

create table public.voice_review_requests (
  business_id           uuid        not null,
  id                    uuid        not null default gen_random_uuid(),
  client_id             uuid        not null,
  pack_id               uuid        not null,
  requested_by_actor_id uuid        not null,
  operation_id          text        not null,
  requested_at          timestamptz not null default clock_timestamp(),
  constraint voice_review_requests_pkey primary key (id),
  constraint voice_review_requests_tenant_id_key unique (business_id, id),
  constraint voice_review_requests_client_id_key unique (business_id, client_id, id),
  constraint voice_review_requests_one_a_round unique (business_id, client_id, pack_id),
  constraint voice_review_requests_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint voice_review_requests_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade,
  constraint voice_review_requests_pack_fkey foreign key (business_id, client_id, pack_id)
    references public.brand_voice_packs (business_id, client_id, id) on delete cascade,
  constraint voice_review_requests_actor_fkey foreign key (business_id, requested_by_actor_id)
    references public.actors (business_id, id)
);

create table public.voice_review_finishes (
  business_id          uuid        not null,
  id                   uuid        not null default gen_random_uuid(),
  client_id            uuid        not null,
  pack_id              uuid        not null,
  finished_by          text        not null,
  finished_by_actor_id uuid        not null,
  operation_id         text        not null,
  finished_at          timestamptz not null default clock_timestamp(),
  constraint voice_review_finishes_pkey primary key (id),
  constraint voice_review_finishes_tenant_id_key unique (business_id, id),
  constraint voice_review_finishes_one_a_round unique (business_id, client_id, pack_id),
  constraint voice_review_finishes_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint voice_review_finishes_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade,
  constraint voice_review_finishes_pack_fkey foreign key (business_id, client_id, pack_id)
    references public.brand_voice_packs (business_id, client_id, id) on delete cascade,
  constraint voice_review_finishes_actor_fkey foreign key (business_id, finished_by_actor_id)
    references public.actors (business_id, id),
  constraint voice_review_finishes_by_known check (finished_by in ('client', 'team'))
);

alter table public.brand_voice_packs
  add column request_id uuid,
  add constraint brand_voice_packs_request_fkey foreign key (business_id, client_id, request_id)
    references public.voice_review_requests (business_id, client_id, id) on delete cascade,
  add constraint brand_voice_packs_first_answers_none check (round > 0 or request_id is null);

create unique index brand_voice_packs_one_per_request
  on public.brand_voice_packs (business_id, client_id, request_id)
  where request_id is not null;

alter table public.voice_review_requests enable row level security;
alter table public.voice_review_requests force row level security;
alter table public.voice_review_finishes enable row level security;
alter table public.voice_review_finishes force row level security;

create policy tenancy_voice_review_requests on public.voice_review_requests
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_voice_review_requests on public.voice_review_requests
  as permissive
  for all
  using (true)
  with check (true);

create policy tenancy_voice_review_finishes on public.voice_review_finishes
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_voice_review_finishes on public.voice_review_finishes
  as permissive
  for all
  using (true)
  with check (true);

-- Written once and read; never changed or removed.
grant select, insert on public.voice_review_requests to ops_astro_app;
grant select, insert on public.voice_review_finishes to ops_astro_app;
