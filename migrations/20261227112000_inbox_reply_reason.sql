-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #4056: a reply in a thread tells the people who wrote in it.
--
-- One reason more, `reply`, on the inbox item. Its fact is the reply's own
-- record, the kind a mention already uses. Widening one check only: every
-- existing row still passes, and restoring the old list reverses it once no
-- row uses the new value.

alter table public.inbox_items drop constraint inbox_items_reason_known;
alter table public.inbox_items add constraint inbox_items_reason_known check (reason in (
  'decision', 'waiting_run', 'run_finished', 'assignment', 'mention', 'incident',
  'client_comment', 'delete_request', 'reply'));
