-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261209062638 a questionnaire submission copied from the voice app.
--
-- `questionnaire.import` copies a client's answers from the voice app's
-- export, and with them that client's latest submission there
-- (`packages/core-records/src/voice/import-store.ts`). The copied row keeps
-- the voice app's own submission time in `submitted_at`, says where it came
-- from in `copied_from` and when it was copied in `copied_at`. A submission
-- made in Ops Astro has neither. The row is still written once and never
-- changed or removed: the application role keeps select and insert only, and
-- the two columns are set by the insert alone.

alter table public.questionnaire_submissions
  add column copied_from text,
  add column copied_at timestamptz,
  add constraint questionnaire_submissions_copied_pair
    check (
      (copied_from is null and copied_at is null)
      or (copied_from = 'voice_app' and copied_at is not null)
    );
