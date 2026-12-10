// SPDX-License-Identifier: AGPL-3.0-only
//
// #2642's part of the restricted-calls contract (20261208100000): each changed
// field of a client record, its old and new value, and the one function that
// installs the client type. With it, each submission of a client's brand voice
// questionnaire and its answer snapshot (20261209002000). Gathered with the other parts in
// `restricted-calls-mandates.ts` and spread into the main lists; the seeds are
// spread into each suite's own. Apart from them to keep each under the line
// limit.

import { randomUUID } from 'node:crypto';

/** Table grants: a field change is written once and read, never changed or removed. */
export const CLIENT_RECORD_GROUPS: readonly (readonly [string, string])[] = [
  ['si', 'record_field_changes'],
  // A brand voice submission is written once and never changed or removed (20261209002000).
  ['si', 'questionnaire_submissions'],
  // A consent receipt copied from the voice app is never changed or removed (20261210051710).
  ['si', 'client_voice_consents'],
];

/**
 * Executed: the client type's install, which the trigger making each client's
 * record calls as the inserting role; security invoker, so it writes no more
 * than its caller may. The trigger function itself is granted to no one.
 */
export const CLIENT_RECORD_EXECUTES: readonly string[] = ['public.client_record_type'];

/**
 * One field change per business at the full schema (`restricted-calls.test.ts`):
 * the journey edits no client's facts. On the business's first record, by its
 * first actor.
 */
export const CLIENT_RECORD_SEEDS: Readonly<Record<string, string>> = {
  'public.record_field_changes': `insert into public.record_field_changes
       (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
     select $1, r.id, 'tier', null, '"Gold"'::jsonb, r.revision, a.id, 'restricted-calls-seed'
       from (select id, revision from public.records where business_id = $1 order by id limit 1) r,
            (select id from public.actors where business_id = $1 order by id limit 1) a
     returning 1`,
};

/**
 * One brand voice submission and one copied consent receipt per business, on the client the
 * suite's own seed writes, by the actor who made it, so a copy of the row meets its keys;
 * spread after that seed.
 */
export const SUBMISSION_SEEDS: Readonly<Record<string, string>> = {
  'public.questionnaire_submissions': `insert into public.questionnaire_submissions
       (business_id, id, client_id, version, answers, record_revision, submitted_by_actor_id,
        operation_id)
     select business_id, gen_random_uuid(), id, 'voice-2026-10-22-v5', '{}'::jsonb, 1,
            created_by_actor_id, 'restricted-calls-seed'
       from public.clients where business_id = $1 order by id limit 1 returning 1`,
  // A consent receipt copied from the voice app onto that client; no journey copies one.
  'public.client_voice_consents': `insert into public.client_voice_consents
       (business_id, client_id, voice_revision, notice_version, terms_agreed,
        privacy_acknowledged, allow_external_ai, accepted_at, recorded_at, privacy_version,
        privacy_source_url, privacy_source_sha256, terms_source_url, terms_policy_id,
        terms_snapshot_sha256, copied_by_actor_id, operation_id)
     select business_id, id, 1, 'restricted-calls-seed', true, true, false, now(), now(),
            'restricted-calls-seed', 'https://example.test/privacy', repeat('a', 64),
            'https://example.test/terms', 'restricted-calls-seed', repeat('b', 64),
            created_by_actor_id, 'restricted-calls-seed'
       from public.clients where business_id = $1 order by id limit 1 returning 1`,
};

/** The same at each migration prefix (`restricted-calls-prefixes.test.ts`), foreign keys off. */
export const CLIENT_RECORD_PREFIX_SEEDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = {
  'public.record_field_changes': {
    record_id: randomUUID(),
    field_key: 'tier',
    old_value: null,
    new_value: 'Gold',
    revision: 1,
    actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
  'public.questionnaire_submissions': {
    client_id: randomUUID(),
    version: 'voice-2026-10-22-v5',
    answers: {},
    record_revision: 1,
    submitted_by_actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
  'public.client_voice_consents': {
    client_id: randomUUID(),
    voice_revision: 1,
    notice_version: 'restricted-calls-seed',
    terms_agreed: true,
    privacy_acknowledged: true,
    allow_external_ai: false,
    accepted_at: '2026-10-11T00:00:00.000Z',
    recorded_at: '2026-10-11T00:00:00.000Z',
    privacy_version: 'restricted-calls-seed',
    privacy_source_url: 'https://example.test/privacy',
    privacy_source_sha256: 'a'.repeat(64),
    terms_source_url: 'https://example.test/terms',
    terms_policy_id: 'restricted-calls-seed',
    terms_snapshot_sha256: 'b'.repeat(64),
    copied_by_actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
};
