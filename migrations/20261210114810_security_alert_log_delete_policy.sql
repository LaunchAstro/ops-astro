-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Enforce retention even when the forwarder issues an unrestricted DELETE.
-- Owner bypass remains for migration and administration of this installation
-- log; the forwarder owns nothing and cannot bypass row security.
-- SELECT must remain allowed because a DELETE whose WHERE reads at also
-- checks the SELECT policy. Column grants still limit what each role reads.
-- Use the current clock so a pass waiting on the forwarder lock judges age
-- after the wait, rather than at its transaction's start.

alter table ops.security_alert_log enable row level security;

create policy security_alert_log_app_read on ops.security_alert_log
  for select to ops_astro_app using (true);

create policy security_alert_log_forwarder_read on ops.security_alert_log
  for select to ops_astro_forwarder using (true);

create policy security_alert_log_forwarder_append on ops.security_alert_log
  for insert to ops_astro_forwarder with check (true);

create policy security_alert_log_forwarder_prune on ops.security_alert_log
  for delete to ops_astro_forwarder
  using (at < clock_timestamp() - interval '90 days');
