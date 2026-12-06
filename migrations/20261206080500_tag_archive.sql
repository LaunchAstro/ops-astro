-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261206080500 tag archive (#2209): a tag of the business's vocabulary set
-- aside and brought back, by `tag.archive` and `tag.unarchive` under the new
-- `tag:manage` key. An archived tag is kept whole: the tasks carrying it keep
-- it and may still drop it, but `tag.list` leaves it out, so the tag field
-- never offers it, and no task takes it while it is archived. A tag is still
-- never deleted (0081), so its name stays taken.
--
-- Both columns are set together or cleared together: when, and by whom. Only
-- these two may be updated by this path; the name stays written once.

alter table public.tags
  add column archived_at          timestamptz,
  add column archived_by_actor_id uuid,
  add constraint tags_archived_by_fkey foreign key (business_id, archived_by_actor_id)
    references public.actors (business_id, id),
  add constraint tags_archived_together check (
    (archived_at is null) = (archived_by_actor_id is null)
  );

grant update (archived_at, archived_by_actor_id) on public.tags to ops_astro_app;
