-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #319: the mark that says an installation holds made-up data only, for tests,
-- a local copy or staging.
--
-- 0058 provisions every installation `made-up`, and the first-client gate let
-- a made-up installation run every command. An installation nobody had moved to
-- real therefore took client data with its gate items open. From here on a
-- made-up installation runs those commands only while it carries this mark.
--
-- It is off by default, so a new or an upgraded installation is unmarked. Only
-- the database's owner sets it (`scripts/ops/test-mark.ts`): the application's
-- role reads the table (0058) and may update `mode` alone (0059), and nothing
-- is granted here. `public.first_client_readiness()` keeps its two columns,
-- which the build running during an upgrade reads.

alter table ops.installation
  add column test_only boolean not null default false;
