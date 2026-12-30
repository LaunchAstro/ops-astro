-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261229105000 brand voice packs (#2739, spec #2711).
--
-- A client's brand voice pack, prepared by hand from their submitted answers and reference files
-- and published by the team: one row per round, holding the thirteen guidance parts, the sixteen
-- writing samples, the submission it was made from and the fingerprint of the answers and files
-- it was made from. `voice_pack.publish` writes it in the transaction that locks the client row
-- (`packages/core-records/src/voice/packs.ts`), the lock every answer, submit and reference
-- change takes first, so a pack is never published over an answer it did not see.
--
-- **A published pack never changes.** The application role may select and insert only. What
-- comes after a pack (its review, its finish) is kept in rows of its own, never here.
--
-- **One pack a round**, from 0 up, for each questionnaire release a client's answers were given
-- on. How many refined rounds a client may ask for is the review's rule, not this table's.
--
-- **Its client's alone.** The keys are the tenant pair, and the submission's key is held with the
-- client's, so a pack cannot name a submission of another client.
--
-- **It goes with its client.** Erasing the client's record takes its packs in the same statement,
-- as it takes its submissions (20261210133305); a submission removed by the runbook's owner
-- statement takes the packs made from it. The application still deletes nothing itself.
--
-- The pack is made from the client's own words: `voice_pack.publish` puts none of it in the
-- audit chain, a refusal or a log.

alter table public.questionnaire_submissions
  add constraint questionnaire_submissions_client_id_key unique (business_id, client_id, id);

create table public.brand_voice_packs (
  business_id           uuid        not null,
  id                    uuid        not null default gen_random_uuid(),
  client_id             uuid        not null,
  questionnaire_version text        not null,
  round                 integer     not null,
  submission_id         uuid        not null,
  fingerprint           text        not null,
  parts                 jsonb       not null,
  samples               jsonb       not null,
  published_by_actor_id uuid        not null,
  operation_id          text        not null,
  published_at          timestamptz not null default clock_timestamp(),
  constraint brand_voice_packs_pkey primary key (id),
  constraint brand_voice_packs_tenant_id_key unique (business_id, id),
  constraint brand_voice_packs_round_key
    unique (business_id, client_id, questionnaire_version, round),
  constraint brand_voice_packs_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint brand_voice_packs_client_fkey foreign key (business_id, client_id)
    references public.clients (business_id, id),
  constraint brand_voice_packs_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade,
  constraint brand_voice_packs_submission_fkey foreign key (business_id, client_id, submission_id)
    references public.questionnaire_submissions (business_id, client_id, id) on delete cascade,
  constraint brand_voice_packs_actor_fkey foreign key (business_id, published_by_actor_id)
    references public.actors (business_id, id),
  constraint brand_voice_packs_version_shape
    check (questionnaire_version ~ '^[a-z]+-[0-9]{4}-[0-9]{2}-[0-9]{2}-v[0-9]+$'),
  constraint brand_voice_packs_round_known check (round >= 0),
  constraint brand_voice_packs_fingerprint_shape check (fingerprint ~ '^[0-9a-f]{64}$'),
  constraint brand_voice_packs_parts_object check (jsonb_typeof(parts) = 'object'),
  -- A case, because Postgres may ask an `and` in either order and the length of no array fails.
  constraint brand_voice_packs_samples_sixteen check (
    case when jsonb_typeof(samples) = 'array' then jsonb_array_length(samples) = 16 else false end)
);

create index brand_voice_packs_submission_idx
  on public.brand_voice_packs (business_id, client_id, submission_id);

alter table public.brand_voice_packs enable row level security;
alter table public.brand_voice_packs force row level security;

create policy tenancy_brand_voice_packs on public.brand_voice_packs
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_brand_voice_packs on public.brand_voice_packs
  as permissive
  for all
  using (true)
  with check (true);

-- Written once and read; never changed or removed.
grant select, insert on public.brand_voice_packs to ops_astro_app;
