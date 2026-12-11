-- SPDX-License-Identifier: AGPL-3.0-only
-- One bounded, coalescing request per login. Token creation remains the mail worker's work.
alter table public.password_reset_tokens
  add constraint password_reset_tokens_login_binding_key unique (business_id, id, login_id);

create table public.password_reset_requests (
  business_id uuid not null,
  login_id uuid not null,
  address text not null check (length(address) between 3 and 254),
  requested_at timestamptz not null default clock_timestamp(),
  token_id uuid,
  handled_at timestamptz,
  primary key (business_id, login_id),
  foreign key (business_id, login_id) references public.logins (business_id, id),
  foreign key (business_id, token_id, login_id) references public.password_reset_tokens (business_id, id, login_id)
);
alter table public.password_reset_requests enable row level security;
alter table public.password_reset_requests force row level security;
create policy tenancy_password_reset_requests on public.password_reset_requests as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_password_reset_requests on public.password_reset_requests as permissive for all
  using (true) with check (true);
grant select, insert, update on public.password_reset_requests to ops_astro_app;

-- The existing encrypted outbox handles recovery links with their own final authority check.
alter table ops.mail_jobs drop constraint mail_jobs_kind_check;
alter table ops.mail_jobs add constraint mail_jobs_kind_check
  check (kind in ('invitation', 'password', 'reset', 'inbox', 'owner_test'));
alter table ops.mail_jobs drop constraint mail_job_shape;
alter table ops.mail_jobs add constraint mail_job_shape check (
  (kind in ('invitation', 'password', 'reset') and source_id is not null and token_id is not null and cardinality(item_ids) = 0)
  or (kind = 'inbox' and source_id is null and token_id is null and cardinality(item_ids) between 1 and 100)
  or (kind = 'owner_test' and source_id is null and token_id is null and cardinality(item_ids) = 0 and recipient_class = 'owner_test'));
