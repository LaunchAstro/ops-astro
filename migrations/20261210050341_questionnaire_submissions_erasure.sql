-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261210050341 a client's brand voice submissions go with its client record.
--
-- The privacy runbook's erasure of a client record (`docs/local/PRIVACY-RUNBOOK.md`, Erasure
-- step 2) deletes the `records` row that shares the client's id, on the application's
-- connection. Each `questionnaire_submissions` row (20261209002000) is a snapshot of that
-- client's brand voice answers, keyed only to the `clients` row, which the erasure keeps, and
-- the application role may only select and insert, so the snapshots outlived the erasure.
--
-- A second key now ties each submission to its client's record and cascades, so deleting the
-- client record removes its submissions in the same statement. Postgres runs the cascade as
-- the table's owner, past its forced row security, so the application still holds select and
-- insert only and can never change or delete a submission itself; no grant, policy or
-- definer is added. The key keeps `business_id`, so a cascade reaches only the record's own
-- business, and once the record is gone the database refuses a submission for that client.
-- The key to `clients` stays as it was.
--
-- Every submission's client has its record (20261208100000 gave each earlier client one and
-- its trigger makes one with each new client; a submit or a copy reads the client through
-- it), so the key validates as added. Its lookups use `questionnaire_submissions_client_idx`.

alter table public.questionnaire_submissions
  add constraint questionnaire_submissions_client_record_fkey foreign key (business_id, client_id)
    references public.records (business_id, id) on delete cascade;
