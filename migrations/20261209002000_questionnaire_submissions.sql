-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261209002000 questionnaire submissions (#2716, spec #2712; CS-11.25).
--
-- A client's brand voice questionnaire submitted: one row per submit, holding
-- a snapshot of the answers as they stood, the questionnaire version, the
-- brand voice record's revision at that moment, who submitted and under which
-- operation. `questionnaire.submit` writes it in the transaction that locks
-- the client row (`packages/core-records/src/voice/submissions-store.ts`), the
-- lock every answer takes first, so an answer is wholly in the snapshot or
-- wholly after it. Submitting again adds a row; a row is never changed or
-- removed: the application role may select and insert only.
--
-- The snapshot is the client's own answers, read back by `questionnaire.get`
-- only when asked; the audit chain names the submission, never an answer
-- (P20). A submission belongs to its client's business, held by the composite
-- keys below and the tenancy policy.

create table public.questionnaire_submissions (
  business_id           uuid        not null,
  id                    uuid        not null default gen_random_uuid(),
  client_id             uuid        not null,
  version               text        not null,
  answers               jsonb       not null,
  record_revision       bigint      not null,
  submitted_by_actor_id uuid        not null,
  operation_id          text        not null,
  -- The instant of the insert, not the transaction's start: two submits keep their order.
  submitted_at          timestamptz not null default clock_timestamp(),
  constraint questionnaire_submissions_pkey primary key (id),
  constraint questionnaire_submissions_tenant_id_key unique (business_id, id),
  -- One submission per person and operation: a resend is the envelope's replay, and this
  -- holds it even where the envelope's lock does not.
  constraint questionnaire_submissions_operation_key
    unique (business_id, submitted_by_actor_id, operation_id),
  constraint questionnaire_submissions_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint questionnaire_submissions_client_fkey foreign key (business_id, client_id)
    references public.clients (business_id, id),
  constraint questionnaire_submissions_actor_fkey foreign key (business_id, submitted_by_actor_id)
    references public.actors (business_id, id),
  constraint questionnaire_submissions_version_shape
    check (version ~ '^[a-z]+-[0-9]{4}-[0-9]{2}-[0-9]{2}-v[0-9]+$'),
  constraint questionnaire_submissions_answers_object check (jsonb_typeof(answers) = 'object'),
  constraint questionnaire_submissions_revision_positive check (record_revision >= 1)
);

create index questionnaire_submissions_client_idx
  on public.questionnaire_submissions (business_id, client_id, submitted_at desc);

alter table public.questionnaire_submissions enable row level security;
alter table public.questionnaire_submissions force row level security;

create policy tenancy_questionnaire_submissions on public.questionnaire_submissions
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_questionnaire_submissions on public.questionnaire_submissions
  as permissive
  for all
  using (true)
  with check (true);

-- Written once and read; never changed or removed.
grant select, insert on public.questionnaire_submissions to ops_astro_app;
