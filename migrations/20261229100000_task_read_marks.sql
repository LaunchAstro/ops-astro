-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #4058: which of a task's messages a member of staff has seen.
--
-- One row for a person and a task, once they have seen a message there: the
-- newest team note they saw and the newest message to the client, apart, as the
-- task's page shows them on two tabs. Each is that message's own time. Unread is
-- derived from it at every read and stored nowhere. Its own person alone moves
-- it, never back, by `task.mark_read`; it is not audited, as a conversation's
-- marker is not (CS-7.25). A purged task takes its rows with it.

create table public.task_read_marks (
  business_id      uuid        not null,
  task_id          uuid        not null,
  person_id        uuid        not null,
  internal_read_at timestamptz,
  client_read_at   timestamptz,
  constraint task_read_marks_pkey primary key (business_id, person_id, task_id),
  constraint task_read_marks_task_fkey foreign key (business_id, task_id)
    references public.records (business_id, id) on delete cascade,
  constraint task_read_marks_person_fkey foreign key (business_id, person_id)
    references public.people (business_id, id),
  constraint task_read_marks_says_something
    check (internal_read_at is not null or client_read_at is not null)
);

-- What the cascade above looks a purged task up by.
create index task_read_marks_task_idx on public.task_read_marks (business_id, task_id);

alter table public.task_read_marks enable row level security;
alter table public.task_read_marks force row level security;

create policy tenancy_task_read_marks on public.task_read_marks
  as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));

create policy authority_task_read_marks on public.task_read_marks
  as permissive for all using (true) with check (true);

grant select, insert, update on public.task_read_marks to ops_astro_app;

-- Where nobody has a mark yet, only messages written since this arrived count, so
-- old tasks do not all light up. Every business here takes this moment; one made
-- later takes its own first.
alter table public.businesses
  add column task_unread_since timestamptz not null default now();

-- Who made a task is said by the audit event of its creation alone. This finds
-- one person's, without reading the chain.
create index audit_events_made_task_idx
  on public.audit_events (business_id, actor_id, subject_record_id)
  where command = 'task.create' and outcome = 'applied';
