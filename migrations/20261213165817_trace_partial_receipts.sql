-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Terminal OTLP acknowledgements are one append-only receipt per event.
-- For these two codes from_tx/from_id identify the event itself, not the
-- cursor before a failed batch. events=1 counts terminal events, not rejected
-- spans: the target identifies no rejected events, and warnings imply no loss.
-- Existing gaps retain their original cursor and batch-count meaning.

alter table public.trace_export_gaps drop constraint trace_export_gaps_code_known;
alter table public.trace_export_gaps add constraint trace_export_gaps_code_known
  check (code in (
    'target_unreachable', 'target_redirect', 'target_timeout', 'target_oversized_reply',
    'target_oversized_body', 'target_malformed_reply', 'target_refused', 'target_forbidden',
    'target_partial_rejection', 'target_partial_warning'));

alter table public.trace_export_gaps add constraint trace_export_gaps_terminal_event
  check (code not in ('target_partial_rejection', 'target_partial_warning')
    or (from_tx is not null and from_id is not null and events = 1));

create unique index trace_export_gaps_terminal_event_idx
  on public.trace_export_gaps (business_id, from_tx, from_id)
  where code in ('target_partial_rejection', 'target_partial_warning');
