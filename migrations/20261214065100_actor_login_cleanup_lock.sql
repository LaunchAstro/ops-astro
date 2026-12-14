-- SPDX-License-Identifier: AGPL-3.0-only
-- Active agent mappings take the same subject lock as person mappings, so
-- scan-login cleanup cannot delete an account while another business maps it.
-- The existing try-lock permits deactivation and refuses a new live mapping
-- during cleanup without waiting or changing existing rows.

create trigger actor_logins_subject_not_in_cleanup
  before insert or update on public.actor_logins
  for each row execute function public.person_login_subject_not_in_cleanup();
