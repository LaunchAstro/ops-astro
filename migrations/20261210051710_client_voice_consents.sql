-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261210051710 a client's consent receipts copied from the voice app.
--
-- `questionnaire.import` copies, with a client's other voice app sections,
-- the consent receipts that client's voice account recorded there
-- (`packages/core-records/src/voice/import-sections-store.ts`): which notice,
-- the terms agreed and the privacy notice acknowledged, the AI choice made, when
-- it was accepted and recorded there, and the policy texts' versions, sources
-- and digests. They are history, read only: a voice app "yes" to outside AI
-- never switches the client's model use on in Ops Astro. One row per voice
-- receipt, keyed by its revision in the voice app, so a second copy writes
-- nothing. The application role may select and insert only, so a copied
-- receipt is never changed or removed by it. The voice account's own id is
-- never copied.
--
-- A receipt belongs to its client: the key to the client cascades, so the
-- privacy runbook's erasure of a client takes its copied receipts in the same
-- statement. Postgres runs the cascade as the table's owner, past its forced
-- row security, so the application still can never delete one itself.

create table public.client_voice_consents (
  business_id                   uuid        not null,
  id                            uuid        not null default gen_random_uuid(),
  client_id                     uuid        not null,
  voice_revision                bigint      not null,
  notice_version                text        not null,
  terms_agreed                  boolean     not null,
  privacy_acknowledged          boolean     not null,
  allow_external_ai             boolean     not null,
  accepted_at                   timestamptz not null,
  recorded_at                   timestamptz not null,
  privacy_version               text        not null,
  privacy_source_url            text        not null,
  privacy_source_sha256         text        not null,
  terms_source_url              text        not null,
  terms_policy_id               text        not null,
  terms_snapshot_sha256         text        not null,
  copied_by_actor_id            uuid        not null,
  operation_id                  text        not null,
  copied_at                     timestamptz not null default clock_timestamp(),
  constraint client_voice_consents_pkey primary key (id),
  constraint client_voice_consents_tenant_id_key unique (business_id, id),
  -- One row per voice receipt and client: copying it again writes nothing.
  constraint client_voice_consents_receipt_key unique (business_id, client_id, voice_revision),
  constraint client_voice_consents_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint client_voice_consents_client_fkey foreign key (business_id, client_id)
    references public.clients (business_id, id) on delete cascade,
  constraint client_voice_consents_actor_fkey foreign key (business_id, copied_by_actor_id)
    references public.actors (business_id, id),
  constraint client_voice_consents_revision_range check (voice_revision between 1 and 2147483647),
  constraint client_voice_consents_sha256_shape check (
    privacy_source_sha256 ~ '^[0-9a-f]{64}$' and terms_snapshot_sha256 ~ '^[0-9a-f]{64}$'
  )
);

create index client_voice_consents_client_idx
  on public.client_voice_consents (business_id, client_id, voice_revision desc);

alter table public.client_voice_consents enable row level security;
alter table public.client_voice_consents force row level security;

create policy tenancy_client_voice_consents on public.client_voice_consents
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_client_voice_consents on public.client_voice_consents
  as permissive
  for all
  using (true)
  with check (true);

-- Copied once and read; never changed or removed.
grant select, insert on public.client_voice_consents to ops_astro_app;
