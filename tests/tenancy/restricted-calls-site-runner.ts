// SPDX-License-Identifier: AGPL-3.0-only
//
// The site runner's role (#1966, 20261228013000): the column grants its
// migration makes, spread into `restricted-calls-catalogue.ts` with the rest.
// A record's data, a delegation's credential digest and who decided a
// correction are left out. `business_id` is updatable where the runner takes
// `for share`, and the tenancy policy keeps its value.

const FROM = '20261228013000';
const ROLE = 'ops_astro_site_runner';

const COLUMNS: readonly (readonly [string, string, string])[] = [
  [
    'UPDATE',
    'public.live_corrections',
    'base_revision check_failures locate_code located_at next_check_at pre_image_digest ' +
      'revision state updated_at verified_at version_digest version_id',
  ],
  [
    'INSERT',
    'public.live_correction_proposals',
    'base_revision business_id correction_id fence lease_id pre_image_blob seam_branch',
  ],
  ['UPDATE', 'public.live_correction_proposals', 'head_commit request_number settled_at state'],
  [
    'SELECT',
    'public.live_correction_receipts',
    'business_id correction_id created_at id observations outcome step',
  ],
  [
    'INSERT',
    'public.live_correction_receipts',
    'business_id correction_id fence id lease_id observations outcome step',
  ],
  [
    'SELECT',
    'public.operations',
    'actor_id business_id command created_at id operation_id outcome record_id result',
  ],
  [
    'INSERT',
    'public.operations',
    'actor_id business_id command id operation_id outcome payload_digest record_id result ' +
      'revision',
  ],
  ['SELECT', 'public.party_sites', 'business_id default_branch holder project repository'],
  ['UPDATE', 'public.party_sites', 'business_id'],
  ['SELECT', 'public.party_site_pages', 'business_id holder page_url path'],
  ['UPDATE', 'public.party_site_pages', 'business_id'],
  ['SELECT', 'public.clients', 'business_id id'],
  [
    'SELECT',
    'public.leases',
    'business_id delegation_id expires_at fence holder_actor_id id state task_id',
  ],
  ['UPDATE', 'public.leases', 'business_id'],
  [
    'SELECT',
    'public.delegations',
    'actions agent_actor_id business_id collections delegate_person_id expires_at id ' +
      'minted_by_actor_id parent_delegation_id purpose purpose_scope_id purpose_scope_kind revocation_cause revoked_at settled_at',
  ],
  ['UPDATE', 'public.delegations', 'business_id'],
  ['UPDATE', 'public.grants', 'business_id'],
  ['SELECT', 'public.task_launches', 'business_id delegation_id'],
  ['SELECT', 'public.actors', 'active business_id id kind person_id'],
  ['SELECT', 'public.memberships', 'active business_id person_id role_key'],
  ['SELECT', 'public.records', 'business_id deleted_at id record_type_id uuid_7'],
  ['SELECT', 'public.record_types', 'business_id id key'],
  ['SELECT', 'public.review_captures', 'business_id revision_id state'],
  ['SELECT', 'public.review_revisions', 'business_id created_at id review_id'],
  ['SELECT', 'public.reviews', 'business_id id page_url party_id path task_id'],
  ['SELECT', 'ops.capture_pool_reviews', 'pool_version review'],
];

export const RUNNER_GRANTS: readonly { readonly from: string; readonly line: string }[] =
  COLUMNS.flatMap(([act, table, columns]) =>
    columns.split(' ').map((column) => ({ from: FROM, line: `${ROLE} ${act} ${table}.${column}` })),
  );
