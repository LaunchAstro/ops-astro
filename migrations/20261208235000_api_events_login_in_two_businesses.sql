-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2718 (#1999 proof 23): the API's outbox takes the `login-in-two-businesses`
-- signal.
--
-- The sign-in server (20261208230000, `apps/api/sign-in-routes.ts`) observes
-- one `login-in-two-businesses` signal for a sign-in refused because its login
-- has rows in two businesses, and the detector raises an alert on one. But
-- 0047's check on `ops.api_events.kind` lists the kinds of its day, so the
-- outbox refused the insert and the alert was never raised. The check now
-- lists that kind too; every other kind and column is as it was. The table
-- belongs to no business and holds no row of one: like every signal, this
-- one carries only a keyed digest as its scope, never a business, subject or
-- address. Constraints only: no row changes.

alter table ops.api_events drop constraint api_events_kind_check;
alter table ops.api_events add constraint api_events_kind_check check (kind in ('error',
  'sign-in-failed', 'authority-changed', 'secret-scan-failed', 'cross-scope-refusal',
  'webhook-signature-failed', 'export', 'login-in-two-businesses')) not valid;
alter table ops.api_events validate constraint api_events_kind_check;
