-- SPDX-License-Identifier: AGPL-3.0-only
--
-- The API's outbox takes the `renewal-cookie-replayed` signal.
--
-- The renewal of a renewable sign-in (20261210061459, `apps/api/auth/renewal.ts`)
-- observes one `renewal-cookie-replayed` signal when a verified token of a kept
-- session is neither its current token nor the one before: the browser keeps
-- one cookie for every tab, so a token two renewals old is a copy kept and
-- replayed, and the detector raises an alert on one. 20261208235000's check on
-- `ops.api_events.kind` lists the kinds of its day, so the outbox would refuse
-- the insert and the alert would never be raised. The check now lists that
-- kind too; every other kind and column is as it was. Like every signal, this
-- one carries only a keyed digest as its scope, never a business, subject or
-- address. Constraints only: no row changes.

alter table ops.api_events drop constraint api_events_kind_check;
alter table ops.api_events add constraint api_events_kind_check check (kind in ('error',
  'sign-in-failed', 'authority-changed', 'secret-scan-failed', 'cross-scope-refusal',
  'webhook-signature-failed', 'export', 'login-in-two-businesses',
  'renewal-cookie-replayed')) not valid;
alter table ops.api_events validate constraint api_events_kind_check;
