-- SPDX-License-Identifier: AGPL-3.0-only
--
-- The read volume alert counts different records, not how often (#3999).
--
-- A read's row in the API's outbox (0047) says which kind of read it was
-- (`what`, the fixed list of `apps/api/alerts/read-kinds.ts`) and which records
-- it handed out (`records`): a mark for each, at most a thousand, a record past
-- them being in `weight` alone. A mark is 64 bits of an HMAC the API computes
-- under the deploy-time key that makes a row's scope, over the business, the
-- kind and the record's id: two rows can be told to hold the same record, and
-- neither says which. Both are empty for every other signal, and for a read an
-- API from before this migration writes. The application group may insert the
-- two beside the four columns it has; it still reads and changes nothing. The
-- forwarder reads the table already.
--
-- After such an alert its caller is quiet for that kind of read for a day, and
-- nobody else is. The forwarder keeps for that in the alert log (0069) a digest
-- of the caller's keyed scope with the kind of read (`scope`), and reads it
-- back. It is empty for every other alert. The forwarder alone among the
-- running roles may write and read it: the application still selects the kind
-- and the time and no more, and the log's row policies (20261210114810) hold
-- for the column as they are.
--
-- Three columns are added, each empty on the rows there are, so no row is
-- rewritten and an API or a forwarder from before goes on as it did.
--
-- Asked before a release, read only: how many rows `ops.api_events` holds, as
-- its two new checks read each once under the table's lock; and whether either
-- table already has a column of these names.

alter table ops.api_events
  add column what text,
  add column records bigint[];
alter table ops.api_events
  add constraint api_events_what_check check (what is null or (kind = 'export' and what in (
    'questionnaire-answers', 'client-record', 'client-list', 'docs-page', 'task', 'task-list',
    'other-list'))) not valid,
  add constraint api_events_records_check check ((what is null) = (records is null)
    and (records is null or (cardinality(records) <= least(weight, 1000)
      and array_position(records, null) is null))) not valid;
alter table ops.api_events validate constraint api_events_what_check;
alter table ops.api_events validate constraint api_events_records_check;
grant insert (what, records) on ops.api_events to ops_astro_app;

alter table ops.security_alert_log
  add column scope text constraint security_alert_log_scope_check
    check (scope ~ '^[0-9a-f]{64}$');
grant insert (scope), select (scope) on ops.security_alert_log to ops_astro_forwarder;
