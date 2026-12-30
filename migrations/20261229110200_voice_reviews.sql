-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261229110200 a client's review of its voice pack (#2740, spec #2711).
--
-- The client's own login grades each of a pack's sixteen samples, may add a note to each, and
-- gives overall feedback (`voice_review.verdict`, `voice_review.feedback`;
-- `packages/core-records/src/voice/reviews.ts`).
--
-- **A save is a new row.** Each is the next revision of its sample, or of the pack's feedback, and
-- names the one it was made on, so a save from a stale tab meets the key and writes nothing. The
-- latest revision is what stands; the application may select and insert only.
--
-- **A note without a verdict is kept and does not count:** its `verdict` is null.
--
-- **Its client's alone.** The pack's key is held with the client's, so a grade cannot name one
-- client and another's pack. Which samples a pack has, and whether its round still takes grades,
-- is asked under the client's lock before the insert.
--
-- **It goes with its client.** Erasing the client's record takes its packs and these with them.
-- The words are the client's own: neither command puts any of them in the audit chain, a refusal
-- or a log.

create table public.voice_review_verdicts (
  business_id       uuid        not null,
  id                uuid        not null default gen_random_uuid(),
  client_id         uuid        not null,
  pack_id           uuid        not null,
  sample_id         text        not null,
  revision          integer     not null,
  verdict           text,
  note              text        not null,
  saved_by_actor_id uuid        not null,
  operation_id      text        not null,
  saved_at          timestamptz not null default clock_timestamp(),
  constraint voice_review_verdicts_pkey primary key (id),
  constraint voice_review_verdicts_tenant_id_key unique (business_id, id),
  constraint voice_review_verdicts_revision_key
    unique (business_id, client_id, pack_id, sample_id, revision),
  constraint voice_review_verdicts_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint voice_review_verdicts_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade,
  constraint voice_review_verdicts_pack_fkey foreign key (business_id, client_id, pack_id)
    references public.brand_voice_packs (business_id, client_id, id) on delete cascade,
  constraint voice_review_verdicts_actor_fkey foreign key (business_id, saved_by_actor_id)
    references public.actors (business_id, id),
  constraint voice_review_verdicts_sample_shape check (sample_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint voice_review_verdicts_revision_positive check (revision >= 1),
  constraint voice_review_verdicts_verdict_known
    check (verdict in ('sounds_like_us', 'close', 'not_us')),
  constraint voice_review_verdicts_note_bounded check (char_length(note) <= 5000)
);

create table public.voice_review_feedback (
  business_id       uuid        not null,
  id                uuid        not null default gen_random_uuid(),
  client_id         uuid        not null,
  pack_id           uuid        not null,
  revision          integer     not null,
  what_works        text        not null,
  what_to_change    text        not null,
  other_notes       text        not null,
  saved_by_actor_id uuid        not null,
  operation_id      text        not null,
  saved_at          timestamptz not null default clock_timestamp(),
  constraint voice_review_feedback_pkey primary key (id),
  constraint voice_review_feedback_tenant_id_key unique (business_id, id),
  constraint voice_review_feedback_revision_key
    unique (business_id, client_id, pack_id, revision),
  constraint voice_review_feedback_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint voice_review_feedback_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade,
  constraint voice_review_feedback_pack_fkey foreign key (business_id, client_id, pack_id)
    references public.brand_voice_packs (business_id, client_id, id) on delete cascade,
  constraint voice_review_feedback_actor_fkey foreign key (business_id, saved_by_actor_id)
    references public.actors (business_id, id),
  constraint voice_review_feedback_revision_positive check (revision >= 1),
  constraint voice_review_feedback_text_bounded
    check (char_length(what_works) <= 5000 and char_length(what_to_change) <= 5000
           and char_length(other_notes) <= 5000)
);

alter table public.voice_review_verdicts enable row level security;
alter table public.voice_review_verdicts force row level security;
alter table public.voice_review_feedback enable row level security;
alter table public.voice_review_feedback force row level security;

create policy tenancy_voice_review_verdicts on public.voice_review_verdicts
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_voice_review_verdicts on public.voice_review_verdicts
  as permissive
  for all
  using (true)
  with check (true);

create policy tenancy_voice_review_feedback on public.voice_review_feedback
  as restrictive
  for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_voice_review_feedback on public.voice_review_feedback
  as permissive
  for all
  using (true)
  with check (true);

-- Each save is written once and read; never changed or removed.
grant select, insert on public.voice_review_verdicts to ops_astro_app;
grant select, insert on public.voice_review_feedback to ops_astro_app;
