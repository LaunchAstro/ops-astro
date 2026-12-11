// SPDX-License-Identifier: AGPL-3.0-only
/** Exact catalogue and restricted-caller probes for the screen publisher owner paths. */
export const SCREEN_DEFINERS: readonly {
  readonly signature: string;
  readonly reason: string;
  readonly path: string;
  readonly firedBy: readonly string[];
}[] = [
  {
    signature: 'live_screen_changed()',
    reason: 'content-free screen invalidation available only through owner triggers',
    path: 'search_path=pg_catalog, public',
    firedBy: [
      'ops.installation insert delete update',
      'ops.last_tested_restore insert delete update',
      'ops.security_alert_log insert delete update',
      'public.activation_occurrences insert delete update',
      'public.activations insert delete update',
      'public.actors insert delete update',
      'public.audit_events insert delete update',
      'public.automation_definitions insert delete update',
      'public.budget_caps insert delete update',
      'public.business_settings insert delete update',
      'public.clients insert delete update',
      'public.connection_clients insert delete update',
      'public.connection_repairs insert delete update',
      'public.connections insert delete update',
      'public.conversation_agent_members insert delete update',
      'public.conversation_messages insert delete update',
      'public.conversation_reply_snapshots insert delete update',
      'public.conversation_reply_targets insert delete update',
      'public.conversation_wrap_ups insert delete update',
      'public.conversations insert delete update',
      'public.custody_secrets insert delete update',
      'public.definition_versions insert delete update',
      'public.delegations insert delete update',
      'public.docs_folders insert delete update',
      'public.docs_page_versions insert delete update',
      'public.docs_pages insert delete update',
      'public.gates insert delete update',
      'public.graduation_classes insert delete update',
      'public.grants insert delete update',
      'public.handback_reports insert delete update',
      'public.inbox_items insert delete update',
      'public.invitations insert delete update',
      'public.leases insert delete update',
      'public.legal_document_versions insert delete update',
      'public.live_correction_proposals insert delete update',
      'public.live_correction_receipts insert delete update',
      'public.live_correction_revert_asks insert delete update',
      'public.live_correction_reviews insert delete update',
      'public.live_corrections insert delete update',
      'public.memberships insert delete update',
      'public.model_calls insert delete update',
      'public.night_round_steps insert delete update',
      'public.occurrence_dispatches insert delete update',
      'public.operations insert delete update',
      'public.people insert delete update',
      'public.person_availability insert delete update',
      'public.person_logins insert delete update',
      'public.person_preferences insert delete update',
      'public.planning_envelopes insert delete update',
      'public.privacy_incidents insert delete update',
      'public.records insert delete update',
      'public.review_astra_reviews insert delete update',
      'public.review_captures insert delete update',
      'public.review_change_requests insert delete update',
      'public.review_decisions insert delete update',
      'public.review_media_assets insert delete update',
      'public.review_pin_carries insert delete update',
      'public.review_revisions insert delete update',
      'public.reviews insert delete update',
      'public.run_definition_pins insert delete update',
      'public.standing_approval_revocations insert delete update',
      'public.standing_approvals insert delete update',
      'public.standing_mandates insert delete update',
      'public.task_delete_requests insert delete update',
      'public.team_conversation_members insert delete update',
      'public.time_entries insert delete update',
      'public.tripwires insert delete update',
    ],
  },
  {
    signature: 'live_screen_client(uuid,text,uuid)',
    reason: 'content-free screen invalidation available only through owner triggers',
    path: 'search_path=pg_catalog, public',
    firedBy: [],
  },
  {
    signature: 'live_screen_conversation(uuid,uuid)',
    reason: 'content-free screen invalidation available only through owner triggers',
    path: 'search_path=pg_catalog, public',
    firedBy: [],
  },
  {
    signature: 'live_screen_route(uuid,jsonb,text)',
    reason: 'content-free screen invalidation available only through owner triggers',
    path: 'search_path=pg_catalog, public',
    firedBy: [],
  },
];

export function screenCall(signature: string): string | undefined {
  if (!signature.startsWith('live_screen_')) return;
  const call = signature
    .replaceAll('uuid', 'null::uuid')
    .replaceAll('text', 'null::text')
    .replaceAll('jsonb', 'null::jsonb');
  return `select public.${call}`;
}
