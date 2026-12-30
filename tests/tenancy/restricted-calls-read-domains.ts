// SPDX-License-Identifier: AGPL-3.0-only
/** Trigger-only live read publishers, including against hosted default grants. */
export const READ_DOMAIN_DEFINERS: readonly {
  readonly signature: string;
  readonly reason: string;
  readonly firedBy: readonly string[];
  readonly path: string;
}[] = [
  {
    signature: 'live_client_read_changed(uuid,uuid)',
    reason: 'content-free client scope invalidation; only the owner trigger path may call it',
    firedBy: [],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_client_read_record(uuid,uuid)',
    reason:
      'resolves a changed record to clients in the same business, called only by owner triggers',
    firedBy: [],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_client_read_emit()',
    reason: 'invalidates CRM and questionnaire projections in the writing transaction',
    firedBy: [
      'public.clients insert delete update',
      'public.records insert delete update',
      'public.record_links insert delete update',
      'public.record_field_changes insert delete update',
      'public.record_external_ids insert delete update',
      'public.questionnaire_submissions insert delete update',
      'public.client_voice_consents insert delete update',
      'public.invitations insert delete update',
      'public.people update',
      'public.field_defs insert delete update',
      'public.record_types insert delete update',
    ],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_client_references_emit()',
    reason: 'tells a client’s questionnaire readers its reference files changed, with no content',
    firedBy: ['public.client_references insert delete update'],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_docs_emit()',
    reason: 'tells a business its Docs changed, in the writing transaction, with no content',
    firedBy: ['public.docs_folders insert delete update', 'public.docs_pages insert delete update'],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_people_emit()',
    reason: 'tells a business its people lists changed, naming no one (#3655)',
    firedBy: [
      'public.memberships insert delete update',
      'public.people update',
      'public.person_availability insert update',
    ],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_public_legal_emit()',
    reason: 'publishes only an already-public legal publication event, never drafts or approvals',
    firedBy: ['public.legal_document_versions insert update'],
    path: 'search_path=pg_catalog, public',
  },
];

/** Null typed arguments keep refusal probes executable without naming tenant data. */
export function readDomainCall(signature: string): string {
  return signature.endsWith('(uuid,uuid)')
    ? `select public.${signature.replace('(uuid,uuid)', '(null::uuid,null::uuid)')}`
    : `select public.${signature}`;
}
