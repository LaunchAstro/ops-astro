-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261209063459 a client's login, by invitation (C39-C).
--
-- A teammate gives one contact of a client a login: an invitation bound to
-- that client and the contact's address, accepted on its one-time link as a
-- team invitation is, which seats the contact with the questionnaire's read
-- and write at that client alone and no membership.
--
-- `client_id` names the client a client invitation is for; a team
-- invitation names none. A client invitation's `role_key` is `client`, a
-- word no membership carries, and only a client invitation carries it.
-- `login_ended_at` is stamped when a teammate ends the login an accepted
-- client invitation made; until then that login is the client's live one.
--
-- One live login or invitation per client: pending, or accepted with its
-- login not ended. The commands judge it under the client row's lock; the
-- index below holds it even where they do not.
--
-- What an invitation is bound to never moves: its client, its address and
-- its person are written once, by the create, and a change to any of them is
-- refused here, whoever asks.

alter table public.invitations
  add column client_id      uuid,
  add column login_ended_at timestamptz,
  add constraint invitations_client_fkey foreign key (business_id, client_id)
    references public.clients (business_id, id),
  add constraint invitations_client_role check ((role_key = 'client') = (client_id is not null)),
  add constraint invitations_login_ended_accepted
    check (login_ended_at is null or (client_id is not null and state = 'accepted'));

create unique index invitations_one_live_client_login
  on public.invitations (business_id, client_id)
  where client_id is not null and (state = 'pending' or (state = 'accepted' and login_ended_at is null));

create function public.invitations_binding_fixed() returns trigger
  language plpgsql
  set search_path = pg_catalog
as $$
begin
  if new.client_id is distinct from old.client_id
     or new.address is distinct from old.address
     or new.person_id is distinct from old.person_id then
    raise exception 'an invitation''s client, address and person are fixed'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger invitations_binding_fixed
  before update on public.invitations
  for each row execute function public.invitations_binding_fixed();

revoke execute on function public.invitations_binding_fixed() from public;

-- A login whose access ended before the provider made it is never made: its
-- owed provision is cancelled (`login-provision-settle.ts`).
alter table public.login_provisions
  drop constraint login_provisions_state_known,
  add constraint login_provisions_state_known
    check (state in ('owed', 'done', 'held', 'cancelled'));
