-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261210050341 a client's brand voice submissions go with its client record.
--
-- The privacy runbook's erasure of a client record (`docs/local/PRIVACY-RUNBOOK.md`, Erasure
-- step 2) deletes the `records` row that shares the client's id, on the application's
-- connection. Each `questionnaire_submissions` row (20261209002000) is a snapshot of that
-- client's brand voice or website onboarding answers (its `form`, 20261210035940), keyed only
-- to the `clients` row, which the erasure keeps, and the application role may only select and
-- insert, so the snapshots outlived the erasure.
--
-- A second key now ties each submission to its client's record and cascades, so deleting the
-- client record removes its submissions in the same statement. Postgres runs the cascade as
-- the table's owner, past its forced row security, so the application still holds select and
-- insert only and can never change or delete a submission itself; no grant, policy or
-- definer is added. The key keeps `business_id`, so a cascade reaches only the record's own
-- business, and once the record is gone the database refuses a submission for that client.
-- The key to `clients` stays as it was.
--
-- Every submission's client has its record unless an erasure made under the earlier runbook
-- took the client record and left its submissions (20261208100000 gave each earlier client a
-- record and its trigger makes one with each new client). So the key is added unchecked and
-- then validated; where such a submission is left, validation is undone, the key stays
-- unvalidated (still checked on every new row and still cascading) and the migration goes on
-- without deleting anything: that submission is a missed copy of an erasure. The runbook's
-- Erasure step 2 finds it (a submission whose client record is gone) and removes it with its
-- one statement on the owner's connection. Its lookups use `questionnaire_submissions_client_idx`.

alter table public.questionnaire_submissions
  add constraint questionnaire_submissions_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade not valid;

do $$
begin
  alter table public.questionnaire_submissions
    validate constraint questionnaire_submissions_client_record_fkey;
exception when foreign_key_violation then
  raise notice 'questionnaire_submissions_client_record_fkey stays unvalidated: a submission '
    'outlived its client record (an earlier erasure); find it with the privacy runbook';
end;
$$;
