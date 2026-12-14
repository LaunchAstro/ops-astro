-- SPDX-License-Identifier: AGPL-3.0-only
--
-- An operator declares the provider using an agent identity. Existing agents
-- have no binding: neither an issuer nor a label supplies a default.
create table public.agent_model_bindings (
  business_id        uuid        not null,
  agent_actor_id     uuid        not null,
  provider           text,
  operator_person_id uuid        not null,
  updated_at         timestamptz not null default clock_timestamp(),
  constraint agent_model_bindings_pkey primary key (business_id, agent_actor_id),
  constraint agent_model_bindings_actor_fkey foreign key (business_id, agent_actor_id)
    references public.actors (business_id, id),
  constraint agent_model_bindings_operator_fkey foreign key (business_id, operator_person_id)
    references public.people (business_id, id),
  constraint agent_model_bindings_provider_known check (provider in ('claude', 'chatgpt'))
);

create function public.agent_model_binding_agent_only() returns trigger
  language plpgsql
  set search_path = pg_catalog, public
  as $$
  begin
    if not exists (
      select 1 from public.actors
       where business_id = new.business_id and id = new.agent_actor_id and kind = 'agent'
    ) then
      raise exception 'agent model bindings require an agent in the same business'
        using errcode = 'check_violation';
    end if;
    return new;
  end;
  $$;

revoke execute on function public.agent_model_binding_agent_only() from public;
create trigger agent_model_binding_agent_only
  before insert or update on public.agent_model_bindings
  for each row execute function public.agent_model_binding_agent_only();

alter table public.agent_model_bindings enable row level security;
alter table public.agent_model_bindings force row level security;
create policy tenancy_agent_model_bindings on public.agent_model_bindings
  as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy read_agent_model_bindings on public.agent_model_bindings
  as permissive for select using (true);

-- Changes use the operator connection and append their audit in the same transaction.
-- Readers use a shared advisory hold: SELECT-only deliberately excludes row-lock writes.
grant select on public.agent_model_bindings to ops_astro_app;
