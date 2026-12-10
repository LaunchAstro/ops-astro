-- SPDX-License-Identifier: AGPL-3.0-only
-- The offline maintenance command wraps historical secret operation fingerprints.
-- Audit evidence is unchanged. Deploy the replay comparator before running it.
alter table public.operations add constraint operations_digest_shape_keyed check (
  payload_digest ~ '^[0-9a-f]{64}$'
  or (command = 'secret.set' and payload_digest ~ '^secret-digest-v1:[0-9a-f]{64}$')
) not valid;
alter table public.operations validate constraint operations_digest_shape_keyed;
alter table public.operations drop constraint operations_digest_shape;
alter table public.operations rename constraint operations_digest_shape_keyed to operations_digest_shape;
