-- SPDX-License-Identifier: AGPL-3.0-only
-- Each business records its current binding observation; this does not enable uploads.
create table public.media_store_install (
  business_id uuid primary key,
  bucket text not null check (length(bucket) between 3 and 63),
  hint text not null check (hint in ('wnam', 'enam', 'weur', 'eeur', 'apac', 'oc')),
  reported_location text not null check (length(reported_location) <= 256),
  abort_incomplete_days integer not null check (abort_incomplete_days between 1 and 7),
  read_at timestamptz not null,
  constraint media_store_install_business_fkey foreign key (business_id, business_id)
    references public.businesses (business_id, id)
);
alter table public.media_store_install enable row level security;
alter table public.media_store_install force row level security;
create policy tenancy_media_store_install on public.media_store_install
  as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_media_store_install on public.media_store_install
  as permissive for all using (true) with check (true);
grant select, insert on public.media_store_install to ops_astro_app;
grant update (bucket, hint, reported_location, abort_incomplete_days, read_at)
  on public.media_store_install to ops_astro_app;
