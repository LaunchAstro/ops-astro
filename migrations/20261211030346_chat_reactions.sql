-- SPDX-License-Identifier: AGPL-3.0-only
create table public.chat_reactions (
  business_id uuid not null,
  message_id uuid not null,
  person_id uuid not null,
  emoji text not null check (emoji in ('👍', '❤️', '😂', '🎉', '👀', '🚀')),
  primary key (business_id, message_id, person_id, emoji),
  foreign key (business_id, message_id) references public.records (business_id, id),
  foreign key (business_id, person_id) references public.people (business_id, id)
);
alter table public.chat_reactions enable row level security;
alter table public.chat_reactions force row level security;
create policy tenancy_chat_reactions on public.chat_reactions as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_chat_reactions on public.chat_reactions as permissive for all
  using (true) with check (true);
grant select, insert, delete on public.chat_reactions to ops_astro_app;
