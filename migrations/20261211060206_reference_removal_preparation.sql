-- SPDX-License-Identifier: AGPL-3.0-only
alter table public.client_references
  drop constraint client_references_status_check,
  drop constraint client_references_check1,
  add constraint client_references_status_check check (status in ('pending', 'ready', 'removing')),
  add constraint client_references_scan_state_check check (
    (status in ('pending', 'removing') and scan_engine is null and scanned_at is null) or
    (status = 'ready' and scan_engine is not null and scanned_at is not null)
  );

create unique index reference_removal_preparation_identity
  on public.audit_events (business_id, actor_id, operation_id)
  where command = 'reference.remove_prepared';
