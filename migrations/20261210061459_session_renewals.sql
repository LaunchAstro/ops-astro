-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A browser session that renews while it is used: the provider's
-- refresh token, kept by the API and never by the page, and the idle rule that
-- ends it.
--
-- One row per provider session (`session_id`, which a refresh carries
-- unchanged). `refresh_sealed` is the provider's live refresh token for the
-- session and `access_sealed` the access token the browser's renewable cookie
-- holds, both sealed under a key only the API holds (`SESSION_RENEWAL_KEY`,
-- AES-256-GCM bound to the session and the column; renewal-sealing.ts), so a
-- reader of this table, the application's role included, finds ciphertext. The
-- checks refuse a value that is not sealed. `current_digest` is the access
-- token's sha256, `previous_digest` the one it replaced (a lost
-- answer or a second tab gets the current token back, unless `hands_over` is
-- false: a step-up's token the page traded replaced it, and that token goes to
-- no other cookie, so the one before renews at the provider instead) and
-- `pending_digest` a token a factor verify minted that the page has not yet
-- traded.
--
-- A row is `adopted` once the page's trade asked for a renewable cookie;
-- before that (the code step kept the token for the trade to come) nothing
-- judges it. `active_at` is the latest input the page reported, never a read.

create table ops.session_renewals (
  session_id uuid primary key,
  subject_digest text not null check (subject_digest ~ '^[0-9a-f]{64}$'),
  refresh_sealed text not null
    check (refresh_sealed ~ '^v1\.[A-Za-z0-9_-]+$' and length(refresh_sealed) <= 800),
  access_sealed text not null
    check (access_sealed ~ '^v1\.[A-Za-z0-9_-]+$' and length(access_sealed) <= 11000),
  current_digest text not null check (current_digest ~ '^[0-9a-f]{64}$'),
  previous_digest text check (previous_digest ~ '^[0-9a-f]{64}$'),
  pending_digest text check (pending_digest ~ '^[0-9a-f]{64}$'),
  hands_over boolean not null default true,
  adopted boolean not null default false,
  active_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp()
);
create index session_renewals_active_at on ops.session_renewals (active_at);
revoke all on ops.session_renewals from public;
grant select, insert, update, delete on ops.session_renewals to ops_astro_app;

-- The session rule (20261013044500), with the renewable session's own limit:
-- when `judge_limit`, a session the page adopted for renewal is refused once
-- 8 hours (`SESSION_IDLE_SECONDS`) have passed since its latest input, or 7
-- days (`SESSION_CAP_SECONDS`) since its first sign-in, however much it is
-- used; every other session keeps the 12 hours from its first sign-in
-- (`SESSION_ABSOLUTE_SECONDS`). The minute of future skew and a
-- missing first sign-in are refused either way. The rest is unchanged.
create or replace function ops.session_refusal(
  subject text, session uuid, signed_in bigint, aal2 boolean, factor_asked boolean,
  judge_limit boolean)
  returns text
  language sql
  stable
  set search_path = pg_catalog
  as $$
    select case
      when judge_limit and (signed_in is null
             or extract(epoch from clock_timestamp()) - signed_in < -60)
        then 'AUTH_SESSION_EXPIRED'
      when judge_limit and coalesce(
             (select r.active_at + make_interval(secs => 28800) <= clock_timestamp()
                     or extract(epoch from clock_timestamp()) - signed_in > 604800
                from ops.session_renewals r
               where r.session_id = session and r.adopted),
             extract(epoch from clock_timestamp()) - signed_in > 43200)
        then 'AUTH_SESSION_EXPIRED'
      when session is not null
           and (select e.ended from ops.session_ended(session, subject, signed_in, 60) e)
        then 'AUTH_SESSION_EXPIRED'
      when factor_asked and not aal2 and cardinality(ops.login_verified_factors(subject)) > 0
        then 'AUTH_SECOND_FACTOR_REQUIRED'
    end
  $$;

-- The API's outbox takes the `renewal-cookie-replayed` signal: a renewable
-- cookie two or more renewals old, presented to the renewal (a copy kept and
-- replayed). 20261208235000's check lists the kinds of its day, so the outbox
-- would refuse it and no alert would be raised. Like every signal it carries
-- only a keyed digest as its scope. Constraints only: no row changes.
alter table ops.api_events drop constraint api_events_kind_check;
alter table ops.api_events add constraint api_events_kind_check check (kind in ('error',
  'sign-in-failed', 'authority-changed', 'secret-scan-failed', 'cross-scope-refusal',
  'webhook-signature-failed', 'export', 'login-in-two-businesses',
  'renewal-cookie-replayed')) not valid;
alter table ops.api_events validate constraint api_events_kind_check;
