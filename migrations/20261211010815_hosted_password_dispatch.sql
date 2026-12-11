-- SPDX-License-Identifier: AGPL-3.0-only
-- Only the token actually presented to the API receives a dispatch receipt.
-- The Edge Function consumes it before sending, including when the answer is lost.
-- Reset windows are global subject records, not tenant parents. Dispatch joins the
-- window and verifies its subject digest before claiming the tenant-qualified token.
alter table public.password_reset_tokens
  add column dispatch_window uuid,
  add column dispatch_claimed_at timestamptz,
  add constraint password_reset_dispatch_spent
    check (dispatch_window is null or spent_at is not null),
  add constraint password_reset_dispatch_claim
    check (dispatch_claimed_at is null or dispatch_window is not null);

grant update (dispatch_window, dispatch_claimed_at) on public.password_reset_tokens to ops_astro_app;

create function public.password_reset_dispatch_once()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if old.dispatch_window is not null and new.dispatch_window is distinct from old.dispatch_window then
    raise exception 'password dispatch receipt cannot change';
  end if;
  if old.dispatch_claimed_at is not null and new.dispatch_claimed_at is distinct from old.dispatch_claimed_at then
    raise exception 'password dispatch is already claimed';
  end if;
  if old.dispatch_claimed_at is null and new.dispatch_claimed_at is not null then
    new.dispatch_claimed_at := clock_timestamp();
  end if;
  return new;
end;
$$;
revoke all on function public.password_reset_dispatch_once() from public;
create trigger password_reset_dispatch_once before update on public.password_reset_tokens
for each row execute function public.password_reset_dispatch_once();

-- An owner's explicit resend starts a fresh generation on the same link.
-- Historical attempts stay untouched; the unique live-token index still applies.
alter table public.first_password_links
  add column generation integer not null default 0 check (generation >= 0),
  add column completed_at timestamptz;
grant update (generation, completed_at) on public.first_password_links to ops_astro_app;
alter table public.password_reset_tokens
  add column link_generation integer not null default 0 check (link_generation >= 0);

-- Preserve successful setups recorded before this column existed.
update public.first_password_links f set completed_at = (
  select max(a.occurred_at) from public.audit_events a
    join public.actors actor on actor.business_id = a.business_id and actor.id = a.actor_id
    join public.person_logins pl on pl.business_id = actor.business_id and pl.person_id = actor.person_id
   where pl.business_id = f.business_id and pl.login_id = f.login_id
     and a.command = 'account.password_changed' and a.outcome = 'applied'
     and a.occurred_at >= f.created_at
);
