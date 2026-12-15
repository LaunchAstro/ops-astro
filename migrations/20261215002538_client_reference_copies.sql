-- SPDX-License-Identifier: AGPL-3.0-only
-- Copy identities remain after a reference is removed, so rerunning an export cannot restore it.
create table public.client_reference_copies (
  business_id uuid not null,
  voice_source_id uuid not null,
  client_id uuid not null,
  reference_id uuid not null,
  manifest_digest text not null check (manifest_digest ~ '^sha256:[0-9a-f]{64}$'),
  source_uploaded_at timestamptz not null,
  copied_at timestamptz,
  primary key (business_id, voice_source_id),
  unique (business_id, reference_id),
  foreign key (business_id, business_id) references public.businesses (business_id, id),
  foreign key (business_id, client_id) references public.clients (business_id, id)
);
alter table public.client_reference_copies enable row level security;
alter table public.client_reference_copies force row level security;
create policy tenancy_client_reference_copies on public.client_reference_copies as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_client_reference_copies on public.client_reference_copies as permissive for all
  using (true) with check (true);
grant select, insert on public.client_reference_copies to ops_astro_app;
grant update (reference_id, copied_at) on public.client_reference_copies to ops_astro_app;

-- Every completion path stamps the identity in the same statement as the ready transition.
create function public.reference_copy_completed() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  update public.client_reference_copies set copied_at = clock_timestamp()
    where business_id = new.business_id and client_id = new.client_id
      and reference_id = new.id and copied_at is null;
  return new;
end;
$$;
revoke all on function public.reference_copy_completed() from public;
create trigger reference_copy_completed after update of status on public.client_references
  for each row when (old.status is distinct from new.status and new.status = 'ready')
  execute function public.reference_copy_completed();
