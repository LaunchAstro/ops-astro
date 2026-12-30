// SPDX-License-Identifier: AGPL-3.0-only
//
// #2642's part of the restricted-calls contract (20261208100000): each changed
// field of a client record, its old and new value, and the one function that
// installs the client type. With it, each submission of a client's brand voice
// questionnaire and its answer snapshot (20261209002000), and a record type's
// choice options and shape history (20261210164800). Gathered with the other parts in
// `restricted-calls-mandates.ts` and spread into the main lists; the seeds are
// spread into each suite's own. Apart from them to keep each under the line
// limit.

import { randomUUID } from 'node:crypto';

/** Table grants: a field change is written once and read, never changed or removed. */
export const CLIENT_RECORD_GROUPS: readonly (readonly [string, string])[] = [
  ['si', 'record_field_changes'],
  // A brand voice submission is written once and never changed or removed (20261209002000).
  ['si', 'questionnaire_submissions'],
  // A published voice pack is never changed or removed (20261229105000).
  ['si', 'brand_voice_packs'],
  // A client's review of its pack: each save is a row, never changed or removed (20261229110200).
  ['si', 'voice_review_verdicts'],
  ['si', 'voice_review_feedback'],
  // A refined round asked for and a review finished, each written once (20261229110300).
  ['si', 'voice_review_requests'],
  ['si', 'voice_review_finishes'],
  // Each writing of a finished pack's portrait is a row of its own (20261229110400).
  ['si', 'voice_pack_portraits'],
  // A consent receipt copied from the voice app is never changed or removed (20261210051710).
  ['si', 'client_voice_consents'],
  // A choice option is retired, never deleted (20261210164800).
  ['siu', 'field_choices'],
  // The shape history is written once and never changed or removed (20261210164800).
  ['si', 'shape_changes'],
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
  // One option and one shape change per business: the journey changes no shape.
  // The option's field is a choice field of its own, so a copy of the row meets its key.
  'public.field_choices': `with f as (
       insert into public.field_defs
         (business_id, id, record_type_id, key, label, value_type, write_mode, origin, kind)
       select $1, gen_random_uuid(), t.id, 'restricted_calls_band', 'Restricted calls band',
              'text', 'generic', 'business', 'choice'
         from (select id from public.record_types where business_id = $1 order by id limit 1) t
       returning id)
     insert into public.field_choices (business_id, field_def_id, key, label, position)
     select $1, f.id, 'restricted_calls_seed', 'Restricted calls seed', 1 from f
     returning 1`,
  'public.shape_changes': `insert into public.shape_changes
       (business_id, record_type_id, shape_revision, actor_id, operation_id, actions)
     select $1, t.id, 2, a.id, 'restricted-calls-seed', '[{"kind":"add_field"}]'::jsonb
       from (select id from public.record_types where business_id = $1 order by id limit 1) t,
            (select id from public.actors where business_id = $1 order by id limit 1) a
     returning 1`,
};

/**
 * One brand voice submission per business, by the actor who made the suite's own seed client,
 * on a client of its own written here with the record the client trigger makes (the seeds run
 * with triggers off), so a copy of the row meets its keys to the client and its record; and one
 * copied consent receipt per business on the suite's own seed client, by the actor who made it.
 * The suite's seed client keeps no record, so a copy of it can fire that trigger again. Spread
 * after that seed.
 */
export const SUBMISSION_SEEDS: Readonly<Record<string, string>> = {
  'public.questionnaire_submissions': `with client as (
       insert into public.clients (business_id, id, name, created_by_actor_id)
       select business_id, gen_random_uuid(), 'restricted calls submitting client',
              created_by_actor_id
         from public.clients where business_id = $1 order by id limit 1
       returning business_id, id, created_by_actor_id
     ), made as (
       insert into public.records (business_id, id, record_type_id, data)
       select c.business_id, c.id, public.client_record_type(c.business_id), '{}'::jsonb
         from client c
       returning 1
     )
     insert into public.questionnaire_submissions
       (business_id, id, client_id, version, answers, record_revision, submitted_by_actor_id,
        operation_id)
     select business_id, gen_random_uuid(), id, 'voice-2026-10-22-v5', '{}'::jsonb, 1,
            created_by_actor_id, 'restricted-calls-seed'
       from client returning 1`,
  // A voice pack on a client, record and submission of its own; no journey publishes one.
  'public.brand_voice_packs': `with client as (
       insert into public.clients (business_id, id, name, created_by_actor_id)
       select business_id, gen_random_uuid(), 'restricted calls voice pack client',
              created_by_actor_id
         from public.clients where business_id = $1 order by id limit 1
       returning business_id, id, created_by_actor_id
     ), made as (
       insert into public.records (business_id, id, record_type_id, data)
       select c.business_id, c.id, public.client_record_type(c.business_id), '{}'::jsonb
         from client c
       returning 1
     ), submission as (
       insert into public.questionnaire_submissions
         (business_id, id, client_id, version, answers, record_revision, submitted_by_actor_id,
          operation_id)
       select business_id, gen_random_uuid(), id, 'voice-2026-10-22-v5', '{}'::jsonb, 1,
              created_by_actor_id, 'restricted-calls-pack-seed'
         from client
       returning business_id, id, client_id, submitted_by_actor_id
     )
     insert into public.brand_voice_packs
       (business_id, client_id, questionnaire_version, round, submission_id, fingerprint, parts,
        samples, published_by_actor_id, operation_id)
     select s.business_id, s.client_id, 'voice-2026-10-22-v5', 0, s.id, repeat('0', 64),
            '{}'::jsonb, (select jsonb_agg(n) from generate_series(1, 16) n),
            s.submitted_by_actor_id, 'restricted-calls-seed'
       from submission s returning 1`,
  // One grade and one feedback on that pack; no journey reviews one.
  'public.voice_review_verdicts': `insert into public.voice_review_verdicts
       (business_id, client_id, pack_id, sample_id, revision, verdict, note, saved_by_actor_id,
        operation_id)
     select p.business_id, p.client_id, p.id, 'website-page-1', 1, 'close', '',
            p.published_by_actor_id, 'restricted-calls-seed'
       from public.brand_voice_packs p where p.business_id = $1 order by p.id limit 1 returning 1`,
  'public.voice_review_feedback': `insert into public.voice_review_feedback
       (business_id, client_id, pack_id, revision, what_works, what_to_change, other_notes,
        saved_by_actor_id, operation_id)
     select p.business_id, p.client_id, p.id, 1, '', '', '', p.published_by_actor_id,
            'restricted-calls-seed'
       from public.brand_voice_packs p where p.business_id = $1 order by p.id limit 1 returning 1`,
  // A refined round asked for on that pack, and its finish.
  'public.voice_review_requests': `insert into public.voice_review_requests
       (business_id, client_id, pack_id, requested_by_actor_id, operation_id)
     select p.business_id, p.client_id, p.id, p.published_by_actor_id,
            'restricted-calls-seed'
       from public.brand_voice_packs p where p.business_id = $1 order by p.id limit 1 returning 1`,
  'public.voice_review_finishes': `insert into public.voice_review_finishes
       (business_id, client_id, pack_id, finished_by, finished_by_actor_id, operation_id)
     select p.business_id, p.client_id, p.id, 'client', p.published_by_actor_id,
            'restricted-calls-seed'
       from public.brand_voice_packs p where p.business_id = $1 order by p.id limit 1 returning 1`,
  'public.voice_pack_portraits': `insert into public.voice_pack_portraits
       (business_id, client_id, pack_id, body, written_by_actor_id, operation_id)
     select p.business_id, p.client_id, p.id, 'seed', p.published_by_actor_id,
            'restricted-calls-seed'
       from public.brand_voice_packs p where p.business_id = $1 order by p.id limit 1 returning 1`,
  // A consent receipt copied from the voice app onto the suite's seed client (the one with no
  // record); no journey copies one.
  'public.client_voice_consents': `insert into public.client_voice_consents
       (business_id, client_id, voice_revision, notice_version, terms_agreed,
        privacy_acknowledged, allow_external_ai, accepted_at, recorded_at, privacy_version,
        privacy_source_url, privacy_source_sha256, terms_source_url, terms_policy_id,
        terms_snapshot_sha256, copied_by_actor_id, operation_id)
     select c.business_id, c.id, 1, 'restricted-calls-seed', true, true, false, now(), now(),
            'restricted-calls-seed', 'https://example.test/privacy', repeat('a', 64),
            'https://example.test/terms', 'restricted-calls-seed', repeat('b', 64),
            c.created_by_actor_id, 'restricted-calls-seed'
       from public.clients c where c.business_id = $1
        and not exists (select 1 from public.records r
                         where r.business_id = c.business_id and r.id = c.id)
      order by c.id limit 1 returning 1`,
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
  'public.brand_voice_packs': {
    client_id: randomUUID(),
    questionnaire_version: 'voice-2026-10-22-v5',
    round: 0,
    submission_id: randomUUID(),
    fingerprint: '0'.repeat(64),
    parts: {},
    samples: Array.from({ length: 16 }, (_, place) => place),
    published_by_actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
  'public.voice_review_verdicts': {
    client_id: randomUUID(),
    pack_id: randomUUID(),
    sample_id: 'website-page-1',
    revision: 1,
    note: '',
    saved_by_actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
  'public.voice_review_feedback': {
    client_id: randomUUID(),
    pack_id: randomUUID(),
    revision: 1,
    what_works: '',
    what_to_change: '',
    other_notes: '',
    saved_by_actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
  'public.voice_review_requests': {
    client_id: randomUUID(),
    pack_id: randomUUID(),
    requested_by_actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
  'public.voice_review_finishes': {
    client_id: randomUUID(),
    pack_id: randomUUID(),
    finished_by: 'client',
    finished_by_actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
  },
  'public.voice_pack_portraits': {
    client_id: randomUUID(),
    pack_id: randomUUID(),
    body: 'seed',
    written_by_actor_id: randomUUID(),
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
  'public.field_choices': {
    field_def_id: randomUUID(),
    key: 'restricted_calls_seed',
    label: 'Restricted calls seed',
    position: 1,
  },
  'public.shape_changes': {
    record_type_id: randomUUID(),
    shape_revision: 2,
    actor_id: randomUUID(),
    operation_id: 'restricted-calls-seed',
    actions: [{ kind: 'add_field' }],
  },
};
