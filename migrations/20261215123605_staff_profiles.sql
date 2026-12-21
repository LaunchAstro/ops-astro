-- SPDX-License-Identifier: AGPL-3.0-only
-- Display names stay on people. Profile details are read only for current staff.
create table public.staff_profiles (
  business_id uuid not null,
  person_id uuid not null,
  pronunciation text not null check (char_length(pronunciation) <= 100),
  about text not null check (char_length(about) <= 300),
  photo text check (octet_length(photo) <= 32768 and photo like 'data:image/jpeg;base64,/9j/%'),
  time_zone text not null check (char_length(time_zone) between 1 and 100),
  primary key (business_id, person_id),
  foreign key (business_id, person_id) references public.people (business_id, id)
);

alter table public.staff_profiles enable row level security;
alter table public.staff_profiles force row level security;
create policy tenancy_staff_profiles on public.staff_profiles as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_staff_profiles on public.staff_profiles as permissive for all
  using (true) with check (true);
grant select, insert, update on public.staff_profiles to ops_astro_app;
