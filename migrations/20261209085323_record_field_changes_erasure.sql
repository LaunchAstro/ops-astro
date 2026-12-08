-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261209085323 a record's field history goes with the record (#2681).
--
-- The privacy runbook's record erasure (`docs/local/PRIVACY-RUNBOOK.md`,
-- Erasure step 2) deletes a `records` row on the application's connection.
-- On a client record with an edited fact, `record_field_changes`' key to the
-- record refused that delete (23503) and the whole erasure rolled back. Those
-- rows hold each edited fact's old and new value: the personal values an
-- erasure is for (director's answer ORCH-2681-SHAPE). So the key now cascades,
-- and deleting the record removes its field history in the same statement.
--
-- Postgres runs the cascade as the table's owner, past its forced row
-- security, so the application still holds select and insert only and can
-- never change or delete a change row itself. The key keeps `business_id`, so
-- a cascade reaches only the record's own business. Nothing else changes: no
-- grant, policy or other key. A Xero contact's change log (#2643) keeps its
-- refusing key (ORCH-2679-RACE-2).

alter table public.record_field_changes
  drop constraint record_field_changes_record_fkey,
  add constraint record_field_changes_record_fkey foreign key (business_id, record_id)
    references public.records (business_id, id) on delete cascade;
