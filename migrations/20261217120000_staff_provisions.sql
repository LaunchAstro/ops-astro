-- SPDX-License-Identifier: AGPL-3.0-only
--
-- The staff tool's receipts (`scripts/ops/add-staff.ts`, #3417): one row for
-- each staff member an operator admits without an invitation, and one for
-- each correction that records an earlier admission's missing address.
--
-- An admission is resumable: its row is reserved before the provider user is
-- made, keeps that user's subject once made, and closes when the person,
-- login, membership, grants and audit events are written, in that last
-- step's transaction. A rerun for the same address resumes the open row and
-- never makes a second provider user. A correction is written closed, once
-- per login, in the transaction that adds the address.
--
-- It holds no secret: an address, a display name, ids and times. Only the
-- tool writes it, on the owner login: the application group holds nothing on
-- it, as with `ops.agent_login_acts`.

create table ops.staff_provisions (
  business_id          uuid        not null,
  id                   uuid        not null default gen_random_uuid(),
  kind                 text        not null check (kind in ('admit', 'reconcile')),
  -- Folded as the address lock and `login_address_held_elsewhere` fold it.
  address              text        not null
    check (address = lower(btrim(address)) and address ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  display_name         text        check (length(btrim(display_name)) between 1 and 200),
  -- Who authorised the act, and the acting identity the rows and grants name.
  granted_by_person_id uuid        not null,
  granted_by_actor_id  uuid        not null,
  provider_subject     text,
  person_id            uuid,
  login_id             uuid,
  phase                text        not null
    check (phase in ('reserved', 'user_made', 'admitted', 'reconciled')),
  created_at           timestamptz not null default clock_timestamp(),
  updated_at           timestamptz not null default clock_timestamp(),
  closed_at            timestamptz,
  constraint staff_provisions_pkey primary key (id),
  constraint staff_provisions_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id),
  constraint staff_provisions_granter_person_fkey foreign key (business_id, granted_by_person_id)
    references public.people (business_id, id),
  constraint staff_provisions_granter_actor_fkey foreign key (business_id, granted_by_actor_id)
    references public.actors (business_id, id),
  constraint staff_provisions_person_fkey foreign key (business_id, person_id)
    references public.people (business_id, id),
  constraint staff_provisions_login_fkey foreign key (business_id, login_id)
    references public.logins (business_id, id),
  -- An admission names its person; a correction its login, person and subject.
  constraint staff_provisions_kind_values check (
    (kind = 'admit' and display_name is not null and phase in ('reserved', 'user_made', 'admitted'))
    or (kind = 'reconcile' and phase = 'reconciled')
  ),
  constraint staff_provisions_phase_values check (
    (phase = 'reserved' and provider_subject is null and login_id is null and closed_at is null)
    or (phase = 'user_made' and provider_subject is not null and login_id is null
        and closed_at is null)
    or (phase in ('admitted', 'reconciled') and provider_subject is not null
        and person_id is not null and login_id is not null and closed_at is not null)
  )
);

-- One open admission per address, in every business: a second run resumes it.
create unique index staff_provisions_open_address_idx
  on ops.staff_provisions (address) where closed_at is null;
-- One provider user is one admission.
create unique index staff_provisions_subject_idx
  on ops.staff_provisions (provider_subject) where kind = 'admit' and provider_subject is not null;
-- One correction per login: a second run finds it and writes nothing.
create unique index staff_provisions_reconcile_idx
  on ops.staff_provisions (business_id, login_id) where kind = 'reconcile';

alter table ops.staff_provisions enable row level security;
alter table ops.staff_provisions force row level security;
create policy tenancy_staff_provisions on ops.staff_provisions
  as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_staff_provisions on ops.staff_provisions
  as permissive for all using (true) with check (true);
revoke all on ops.staff_provisions from public;
