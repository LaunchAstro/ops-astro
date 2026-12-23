-- SPDX-License-Identifier: AGPL-3.0-only
-- Owner decisions Q76 and Q77: a task's readers see who is working on it now,
-- so a timer starting, stopping or changing is a change to its task. Stamp the
-- task as a run event or planned run does (`live_task_topic`, 0065): the SSE
-- stream hears it at commit, and the deferred `live_changes_emit` sends the
-- hosted signal. The signal names the task alone; it carries no time and no
-- person. An entry with no task (detached when its task is deleted) stamps
-- nothing.
create trigger time_entries_live after insert or update on public.time_entries
  for each row when (new.task_id is not null)
  execute function public.live_task_topic();
