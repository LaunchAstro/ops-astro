-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Enquiries a form outside the app sends in (#3342). One row for each message, kept as it was
-- typed and never changed or removed by the application: a second message, or the same one edited
-- and sent again, is a new row beside the first (#3343), so nobody can write over another's.
--
-- `delivery_id` is the signed message's own id. Unique in the business, it is what makes one
-- message one row, whichever copy of the app took it. `enquiry_id` comes from the sender's page
-- and proves nothing, so nothing is looked up by it.
--
-- `client_id` is the lead or client it was filed at, and `matched_by` says why: a new lead, a
-- known email or the business name alone. Both were typed by a stranger and checked by nobody.
create table public.enquiries (
  business_id uuid not null,
  id uuid not null default gen_random_uuid(),
  client_id uuid not null,
  form_key text not null check (form_key ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  delivery_id text not null check (delivery_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  enquiry_id text not null check (enquiry_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  matched_by text not null check (matched_by in ('new', 'email', 'name')),
  sent_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  name text not null check (length(name) between 1 and 200),
  email text not null check (length(email) between 1 and 254),
  -- The form the match reads, beside the address as typed.
  email_normal text not null check (length(email_normal) between 1 and 254),
  phone text not null default '' check (length(phone) <= 80),
  business_name text not null default '' check (length(business_name) <= 200),
  interest text not null default '' check (length(interest) <= 200),
  how_heard text not null default '' check (length(how_heard) <= 200),
  message text not null check (length(message) between 1 and 10000),
  page text not null default '' check (length(page) <= 500),
  source text not null check (source ~ '^[a-z][a-z0-9-]{0,63}$'),
  attribution jsonb not null default '{}'::jsonb
    check (jsonb_typeof(attribution) = 'object' and length(attribution::text) <= 20000),
  -- The form's own further questions, in its order: [{key, question, value, answer}].
  answers jsonb not null default '[]'::jsonb
    check (jsonb_typeof(answers) = 'array' and jsonb_array_length(answers) <= 20
           and length(answers::text) <= 40000),
  primary key (id),
  unique (business_id, id),
  constraint enquiries_one_delivery unique (business_id, delivery_id),
  foreign key (business_id, business_id) references public.businesses (business_id, id),
  foreign key (business_id, client_id) references public.clients (business_id, id)
);

create index enquiries_client_idx on public.enquiries (business_id, client_id, received_at desc);
create index enquiries_email_idx on public.enquiries (business_id, email_normal, received_at desc);
create index enquiries_received_idx on public.enquiries (business_id, received_at desc);

alter table public.enquiries enable row level security;
alter table public.enquiries force row level security;
create policy tenancy_enquiries on public.enquiries as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_enquiries on public.enquiries as permissive for all
  using (true) with check (true);

revoke all on public.enquiries from public;
grant select, insert on public.enquiries to ops_astro_app;
