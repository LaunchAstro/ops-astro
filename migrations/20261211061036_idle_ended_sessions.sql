-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Which renewable sessions ended at their idle end (8 hours with no input,
-- `ops.session_renewals`). The tab keeps the person's unsaved drafts only at
-- that ending, and the server refuses its renewal alike for every ending, so
-- it keeps this one: the renewal that ends an idle session and the insert
-- sweep each write the session here, in the same transaction that deletes its
-- renewal row, and a later renewal of the session reads it once the row is
-- gone, answering `AUTH_SESSION_IDLE` and not `AUTH_SESSION_EXPIRED`.
--
-- As `ops.ended_provider_sessions` (0061), the row is the session's id and
-- the time, and nothing else: no person, login or business. The renewal
-- answers it only to a verified token of that very session. The application
-- group may insert and read that one column; it changes and removes nothing,
-- and the time is the database's own. An idle end stays one.

create table ops.idle_ended_sessions (
  session_id uuid primary key,
  ended_at timestamptz not null default now()
);
revoke all on ops.idle_ended_sessions from public;
grant select (session_id), insert (session_id) on ops.idle_ended_sessions to ops_astro_app;
