-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #716: a save whose answer was lost can arrive after a later save from the
-- same browser page, and it replaced that later choice. Each numbered save now
-- leaves its page's mark beside the value: `{ "<page>": { "n": <number>,
-- "at": <time> } }`, the highest number that page has saved here. A lower one
-- arriving later is left out, in the upsert itself, under the row's own lock
-- (`packages/core-records/src/preferences/save-marks.ts`). A mark names a page
-- load by a random id and nobody. Marks are the upsert's own: no read selects
-- them, and a colleague's view of a row must go on naming its columns.
--
-- A constant default, so neither table is rewritten. A server from before this
-- names neither column: it writes as it did and leaves the marks as they are.
-- The tables' own policies and grants cover the columns.
alter table public.person_preferences
  add column save_marks jsonb not null default '{}'::jsonb;

alter table public.person_availability
  add column save_marks jsonb not null default '{}'::jsonb;
