-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A side-chat thread off the tab row and back (#2209 C).
--
-- One column on the conversation, set by `conversation.archive` and cleared by
-- `conversation.unarchive`, both its owner's alone. Null is on the tab row;
-- `conversation.list` leaves out a thread where it is set, and the message,
-- rename, page and model writes refuse one. Nothing else reads it: the read
-- at its address, the wrap-up at quiet and the purge treat an archived thread
-- as before, and the purge keeps the column, as it keeps the title.
--
-- Who archived it needs no column: only its owner can, and the command's own
-- audit event names them. The conversation's table grants already cover the
-- column (0092: select, insert, update to the application).

alter table public.conversations add column archived_at timestamptz;
