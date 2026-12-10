-- SPDX-License-Identifier: AGPL-3.0-only

alter table public.client_model_requests
  add column requested_enabled boolean not null default true,
  drop constraint client_model_requests_providers_named,
  add constraint client_model_requests_providers_named check (
    (requested_enabled and cardinality(providers) > 0)
    or (not requested_enabled and cardinality(providers) = 0)
  );
