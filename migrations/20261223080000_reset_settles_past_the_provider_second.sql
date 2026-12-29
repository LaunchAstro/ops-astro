-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A reset's window settles at this database's moment, but a session's first
-- sign-in stamp is the provider's clock, which the verifier serves up to 60
-- seconds ahead (`SIGN_IN_CLOCK_SKEW_SECONDS`). So with the provider ahead, a
-- session the old password signed in just before the reset was stamped after
-- the settle, and served (#1042).
--
-- The settle may now send `provider_at`, the time the provider answered the
-- password update with. When that is no more than 60 seconds ahead of the
-- settle, the window settles no earlier than the provider's next whole second,
-- since the provider stamps sign-ins in whole seconds, rounded down.
--
-- This only moves the settle later. `subject_resets_settle_once`
-- (20261005144947) is unchanged and fires first, triggers firing in name
-- order: it sets this database's moment and refuses a second settle. A time
-- further ahead, or none, changes nothing here; the reset then ends the
-- login's sessions as a failed one does (`account-password.ts`).

alter table ops.subject_resets add column provider_at timestamptz;
grant update (provider_at) on ops.subject_resets to ops_astro_app;

create function ops.subject_resets_settle_provider_second()
  returns trigger
  language plpgsql
  set search_path = pg_catalog
as $$
begin
  if new.provider_at <= new.settled_at + interval '60 seconds' then
    new.settled_at := greatest(
      new.settled_at, date_trunc('second', new.provider_at) + interval '1 second');
  end if;
  return new;
end;
$$;

revoke all on function ops.subject_resets_settle_provider_second() from public;

create trigger subject_resets_settle_provider_second
  before update on ops.subject_resets
  for each row execute function ops.subject_resets_settle_provider_second();
