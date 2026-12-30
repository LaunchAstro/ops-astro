-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Forms made in the app and shown on a website by a snippet (#4151, #4204). The store is
-- `packages/core-records/src/clients/enquiry-forms.ts`; the commands over it are `form.*`, each
-- `settings:manage` on the business. This is the one migration of the six tickets.
--
-- **A form holds its draft; a version holds what was published, whole.** The questions, the
-- privacy notice, the websites, the other contact and the words of thanks are one `content`, so
-- nothing about a form that is on a website changes but by publishing. A version is inserted and
-- read, never changed or removed: the application holds no such grant.
--
-- **A form's key starts with `embed-`, and nothing else does.** Such a form is open to anybody, so
-- the signed way (#3342) may never file under its key: its setting refuses one, and
-- `enquiries_open_form_marked` below refuses the row.
--
-- **An open form's delivery id starts with `form:`.** A delivery id is one for the whole business
-- and one seen before is answered as recorded. The signed way's ids hold no colon, so no message
-- through an open form can take the id of a signed one.

create table public.enquiry_forms (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  form_key text not null check (form_key ~ '^embed-[a-z0-9][a-z0-9-]{0,57}$'),
  name text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  state text not null default 'draft' check (state in ('draft', 'published', 'closed')),
  -- The draft: `FormContent` in the store, which may still lack what publishing asks for.
  content jsonb not null
    check (jsonb_typeof(content) = 'object' and length(content::text) <= 100000),
  -- One more for each saved draft; a save names the one it read.
  revision integer not null default 1 check (revision >= 1),
  -- The draft's revision that was published last; the draft is ahead when it is smaller.
  published_revision integer check (published_revision between 1 and revision),
  -- When this form last told the team that it had reached its limit (#4211), one an hour.
  alerted_at timestamptz,
  created_by_actor_id uuid not null,
  updated_by_actor_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (id),
  unique (business_id, id),
  unique (business_id, id, form_key),
  constraint enquiry_forms_one_key unique (business_id, form_key),
  constraint enquiry_forms_draft_unpublished
    check ((state = 'draft') = (published_revision is null)),
  foreign key (business_id, business_id) references public.businesses (business_id, id),
  foreign key (business_id, created_by_actor_id) references public.actors (business_id, id),
  foreign key (business_id, updated_by_actor_id) references public.actors (business_id, id)
);

create table public.enquiry_form_versions (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  form_id uuid not null,
  form_key text not null,
  number integer not null check (number >= 1),
  name text not null check (char_length(name) between 1 and 120),
  content jsonb not null
    check (jsonb_typeof(content) = 'object' and length(content::text) <= 100000),
  published_by_actor_id uuid not null,
  published_at timestamptz not null default clock_timestamp(),
  primary key (id),
  unique (business_id, id),
  unique (business_id, id, form_key),
  constraint enquiry_form_versions_one_number unique (business_id, form_id, number),
  -- What no published form may lack, whoever writes the row. Each is false where a part is missing.
  constraint enquiry_form_versions_complete check (
    coalesce(content ->> 'contact', '') <> ''
    and coalesce(content #>> '{notice,policyUrl}', '') ~ '^https://'
    and coalesce(jsonb_array_length(content -> 'websites') between 1 and 20, false)
    and coalesce(jsonb_array_length(content -> 'questions') <= 10, false)
    and not jsonb_path_exists(
      content,
      '$.websites[*] ? (!(@ like_regex "^https://[a-z0-9-]+([.][a-z0-9-]+)+(:[0-9]{1,5})?$"))'
    )
  ),
  foreign key (business_id, business_id) references public.businesses (business_id, id),
  foreign key (business_id, form_id, form_key)
    references public.enquiry_forms (business_id, id, form_key),
  foreign key (business_id, published_by_actor_id) references public.actors (business_id, id)
);

-- One row for each message a caller sent through an open form (#4211), under a keyed mark that
-- changes daily, never the caller's address. Gone after 24 hours.
create table public.enquiry_form_callers (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  caller_mark text not null check (caller_mark ~ '^[0-9a-f]{64}$'),
  taken_at timestamptz not null default clock_timestamp(),
  primary key (id),
  unique (business_id, id),
  foreign key (business_id, business_id) references public.businesses (business_id, id)
);
create index enquiry_form_callers_mark_idx
  on public.enquiry_form_callers (business_id, caller_mark, taken_at desc);
create index enquiry_form_callers_age_idx on public.enquiry_form_callers (business_id, taken_at);

-- How many messages one pass has taken (#4211), three at the most. It says nothing of a person.
create table public.enquiry_form_passes (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  pass_mark text not null check (pass_mark ~ '^[0-9a-f]{64}$'),
  taken smallint not null default 1 check (taken between 1 and 3),
  first_at timestamptz not null default clock_timestamp(),
  primary key (id),
  unique (business_id, id),
  constraint enquiry_form_passes_one_mark unique (business_id, pass_mark),
  foreign key (business_id, business_id) references public.businesses (business_id, id)
);
create index enquiry_form_passes_age_idx on public.enquiry_form_passes (business_id, first_at);

-- The version an enquiry's form showed; none for the signed way. The version is one of the
-- form the row names, by its key.
alter table public.enquiries
  add column form_version_id uuid,
  add constraint enquiries_form_version_fkey foreign key (business_id, form_version_id, form_key)
    references public.enquiry_form_versions (business_id, id, form_key),
  add constraint enquiries_open_form_marked
    check ((form_version_id is not null) = (form_key ~ '^embed-')),
  drop constraint enquiries_delivery_id_check,
  add constraint enquiries_delivery_id_check check (
    case when form_version_id is null then delivery_id ~ '^[A-Za-z0-9_-]{1,64}$'
         else delivery_id ~ '^form:[0-9a-f]{48}$' end
  );
create index enquiries_form_idx on public.enquiries (business_id, form_key, received_at desc);

alter table public.enquiry_forms enable row level security;
alter table public.enquiry_forms force row level security;
alter table public.enquiry_form_versions enable row level security;
alter table public.enquiry_form_versions force row level security;
alter table public.enquiry_form_callers enable row level security;
alter table public.enquiry_form_callers force row level security;
alter table public.enquiry_form_passes enable row level security;
alter table public.enquiry_form_passes force row level security;

create policy tenancy_enquiry_forms on public.enquiry_forms as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_enquiry_forms on public.enquiry_forms as permissive for all
  using (true) with check (true);
create policy tenancy_enquiry_form_versions on public.enquiry_form_versions as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_enquiry_form_versions on public.enquiry_form_versions as permissive for all
  using (true) with check (true);
create policy tenancy_enquiry_form_callers on public.enquiry_form_callers as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_enquiry_form_callers on public.enquiry_form_callers as permissive for all
  using (true) with check (true);
create policy tenancy_enquiry_form_passes on public.enquiry_form_passes as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_enquiry_form_passes on public.enquiry_form_passes as permissive for all
  using (true) with check (true);

revoke all on public.enquiry_forms, public.enquiry_form_versions, public.enquiry_form_callers,
  public.enquiry_form_passes from public;
-- A form's key and maker never change, and no form is removed: its enquiries name it.
grant select, insert on public.enquiry_forms to ops_astro_app;
grant update (name, state, content, revision, published_revision, alerted_at, updated_by_actor_id,
              updated_at)
  on public.enquiry_forms to ops_astro_app;
grant select, insert on public.enquiry_form_versions to ops_astro_app;
grant select, insert, delete on public.enquiry_form_callers to ops_astro_app;
grant select, insert, delete on public.enquiry_form_passes to ops_astro_app;
grant update (taken) on public.enquiry_form_passes to ops_astro_app;
