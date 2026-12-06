-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261206081000 client archive (#2209): a client of the business set aside
-- and brought back, by `client.archive` and `client.unarchive` under
-- `record:manage`. An archived client is kept whole, its tasks and grants
-- untouched, left out of `client.list` and marked archived on the Access
-- read, whose pickers skip it; no task is linked to it while it is
-- archived. A client is still never deleted (0055).
--
-- Both columns are set together or cleared together: when, and by whom. Only
-- these two may be updated by this path; the name stays written once.

alter table public.clients
  add column archived_at          timestamptz,
  add column archived_by_actor_id uuid,
  add constraint clients_archived_by_fkey foreign key (business_id, archived_by_actor_id)
    references public.actors (business_id, id),
  add constraint clients_archived_together check (
    (archived_at is null) = (archived_by_actor_id is null)
  );

grant update (archived_at, archived_by_actor_id) on public.clients to ops_astro_app;
