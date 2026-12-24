-- SPDX-License-Identifier: AGPL-3.0-only
--
-- The API's outbox takes the `password-refused` signal (#1452).
--
-- The sign-in page reports a password the provider refused
-- (`apps/api/refused-password-report.ts`). Such a report is a signal of its
-- own, counted apart from the failed sign-ins the API saw itself, so
-- `ops.api_events.kind` lists it; every other kind and column is as it was
-- (20261210192108).
--
-- The forwarder raises that signal's alert at most once in 15 minutes. It
-- reads when it last did from `ops.security_alert_log`, so it may read the
-- kind there beside the time it already reads (20261114112100). No other role
-- gains anything, and no row changes.

alter table ops.api_events drop constraint api_events_kind_check;
alter table ops.api_events add constraint api_events_kind_check check (kind in ('error',
  'sign-in-failed', 'authority-changed', 'secret-scan-failed', 'cross-scope-refusal',
  'webhook-signature-failed', 'export', 'login-in-two-businesses',
  'renewal-cookie-replayed', 'password-refused')) not valid;
alter table ops.api_events validate constraint api_events_kind_check;

grant select (kind) on ops.security_alert_log to ops_astro_forwarder;
