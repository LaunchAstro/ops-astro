-- SPDX-License-Identifier: AGPL-3.0-only
-- #4199: a step names the comment its last result was written as. A comment's
-- kind is its writer's to send, so 'system' alone never proves that
-- `onboarding.step_result` wrote it; this column is written by that act only.
-- A step recorded before this has none, and its result still reads on its task.
-- It is no foreign key: a comment purged later leaves the step standing, and
-- the read then shows no result.
alter table public.onboarding_steps add column result_comment_id uuid;
grant update (result_comment_id) on public.onboarding_steps to ops_astro_app;
