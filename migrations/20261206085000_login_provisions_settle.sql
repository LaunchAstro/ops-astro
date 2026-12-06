-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #1734: the endings loop settles the logins accepted invitations owe the
-- provider (`login_provisions`, 20261013053949). It runs on the application
-- login, inside each business's tenancy, so the application group is granted
-- the three columns a settle writes: a claim counts a try and stamps
-- `updated_at`; its answer moves `state` from owed to done or held. Nothing
-- else on the row changes, and nothing is deleted.

grant update (state, tries, updated_at) on public.login_provisions to ops_astro_app;
