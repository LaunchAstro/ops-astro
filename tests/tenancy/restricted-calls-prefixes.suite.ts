// SPDX-License-Identifier: AGPL-3.0-only
//
// I06 and M02 at every migration prefix: the same actual calls as
// `restricted-calls.test.ts`, made after each migration rather than only after
// the last.
//
// Every prefix is chosen, not a sample of them. Each is a state a
// deployment can stop in between two migrations, a prefix is cheap here, and
// choosing a subset would mean deciding in advance which migration cannot have
// opened anything, which is the question this suite exists to ask.
//
// The migrations are applied by the prefix harness, `proveEachPrefix`, one
// migration per call on one database, so the catalogue, composite-key and
// default-deny findings are the harness's own at each step and nothing of it is
// copied here. After each step the live calls run against whatever tables and
// functions exist at that moment.
//
// The seed is two businesses, written by the owner once `businesses` exists,
// and then one row per business in every other tenant table that exists at
// the prefix, so the tenancy filter is shown on rows and not on empty tables
// (TC:108). The rows are the acceptance world's own, one per table, taken once
// from a full-schema world and written by the owner with triggers and foreign
// keys off, since an intermediate prefix has no journey to write them; the
// tables the journey leaves empty get a row made here. They are removed
// again before the next migration, so no migration meets a row it did not
// expect. The worker role is created by 0008, but roles belong to
// the cluster rather than the database, so on a server where any database has
// reached 0008 it exists at every prefix and is called there; where it does
// not exist it is not called, and the tally says which.
//
// Every table is watched while the calls are made (restricted-calls-every-table.ts).
// The rows after one prefix of part 1 (`WATCH_ROWS`) each plant a write and find it.
//
// The suite runs in PREFIX_PARTS parts, one test file each
// (restricted-calls-prefixes.test.ts for part 1, then -2, -3 and -4), so a
// runner that runs files side by side runs the parts side by side, each on a
// database of its own; it ran as one file of 40 minutes before (#3233's
// follow-up). Every part applies every migration in order, since each prefix
// is the state the one before it left, and proves only its share of the
// prefixes (`inPart`), so every prefix is proved once across the parts. The
// hosted runner splits each part file again, SUITE_PART=j/k from
// tests/db/shard-plan.json `parts`, into shorter items, and the land fast gate
// skips the files so listed, as it skipped the one file before.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { describePrefix, proveEachPrefix } from '../support/prefix-harness.ts';
import { inPart, suitePart } from '../../scripts/db-shards.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { createWorld } from '../acceptance/world.ts';
import {
  callModelOnTheJourney,
  walkTheJourney,
  walkTheOtherLineages,
} from '../acceptance/restart-harness.ts';
import { APPLICATION_EXECUTES, WORKER_ROLE, describeOutcome } from './restricted-calls-cases.ts';
import {
  catalogueFunctions,
  catalogueTables,
  reached,
  type CatalogueTable,
} from './restricted-calls-catalogue.ts';
import {
  APPLICATION_CALLERS,
  OPERATIONS,
  callFor,
  copyRowFinding,
  copyStatement,
  expectedOutcome,
  fingerprint,
  meets,
  openCallers,
  ownRowJson,
  ownRows,
  statementFor,
  tally,
  type CallerName,
  type Callers,
} from './restricted-calls-callers.ts';
import { columnUpdateFindings } from './restricted-calls-columns.ts';
import { watchEveryTable } from './restricted-calls-every-table.ts';
import { SET_ANSWERS } from './restricted-calls-live-links.ts';
import { CLIENT_RECORD_PREFIX_SEEDS } from './restricted-calls-client-records.ts';
import {
  CLIENT_REFERENCE_PREFIX_SEEDS,
  clientReferencePrefixJson,
} from './restricted-calls-client-references.ts';
import { EXTERNAL_ID_PREFIX_SEEDS } from './restricted-calls-external-ids.ts';
import { oneAtATime } from '../support/one-at-a-time.ts';

const serverUrl = databaseUrlFromEnvironment();
const onDisk = readMigrations('migrations');
/** The parts it runs in, one test file each: restricted-calls-prefixes.test.ts, then -2, -3 and -4. */
export const PREFIX_PARTS = 4;
/** The part files, part 1 first. */
export const PART_FILES: readonly string[] = ['', '-2', '-3', '-4'].map(
  (n) => `tests/tenancy/restricted-calls-prefixes${n}.test.ts`,
);
/**
 * A part file's own share when the hosted runner splits it again (tests/db/shard-plan.json
 * `parts`, SUITE_PART=j/k); unset, the file proves its whole part.
 */
const SUB_PART = suitePart(process.env['SUITE_PART']);
/** One prefix's catch-up, seed and calls: over 60 s on a quiet M5 by #2385. */
const PREFIX_TIMEOUT = 300_000;

/** SHA-256 of the four bytes `seed`, so the audit copy's own check holds. */
const SEED_DIGEST = createHash('sha256').update('seed').digest('hex');

/**
 * Columns unique across the whole installation, so each business's seed row names its own:
 * a site's repository and hosting project are bound once (C80), an agent login
 * act's address is one generation of one agent in every business, and an open
 * staff admission's address is one in every business.
 */
function installationUnique(table: string, business: string): Record<string, string> {
  if (table === 'public.party_sites') {
    return { repository: `seed/${business}`, project: `prj_${business}` };
  }
  if (table === 'ops.agent_login_acts') return { email: `agent-${business}+g1@example.test` };
  if (table === 'ops.staff_provisions') return { address: `staff-${business}@example.test` };
  return {};
}

const SEED_PARTY = randomUUID();
const SEED_PAGE_PARTY = randomUUID();

/** Rows for the tables the journey leaves empty; foreign keys are off when they are written. */
const UNREACHED: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  // #2642: a client's changed field; the journey edits no client's facts.
  ...CLIENT_RECORD_PREFIX_SEEDS,
  ...CLIENT_REFERENCE_PREFIX_SEEDS,
  // #2643: a client's Xero contact and its change; the journey pastes none.
  ...EXTERNAL_ID_PREFIX_SEEDS,
  'public.person_identifiers': {
    person_id: randomUUID(),
    kind: 'email',
    value: 'restricted-calls-seed',
    observed_value: 'restricted-calls-seed',
    source_system: 'restricted_calls',
  },
  'public.person_merges': {
    surviving_person_id: randomUUID(),
    absorbed_person_id: randomUUID(),
    decided_by_actor_id: randomUUID(),
    evidence: 'restricted_calls seed',
  },
  'public.record_links': {
    link_type: 'restricted_calls',
    from_record_id: randomUUID(),
    to_record_id: randomUUID(),
  },
  // T3e2: the journey drops nothing.
  'public.outage_reports': { cause: 'worker_lost' },
  // A cleared secret, whole with no sealed value (C31).
  'public.custody_secrets': {
    name: 'restricted-calls.seed',
    scope_kind: 'business',
    scope_id: null,
  },
  // The connector fleet (MP-14-7a): nothing the journey does writes one.
  'public.connections': {
    connector_key: 'restricted-calls',
    label: 'restricted calls',
    status: 'active',
  },
  'public.connection_clients': { connection_id: randomUUID(), client_id: randomUUID() },
  'public.connection_repairs': {
    connection_id: randomUUID(),
    connection_revision: 1,
    started_by_actor_id: randomUUID(),
  },
  // Tripwires and the night round (MP-14-8): nothing the journey does writes one.
  'public.tripwires': {
    what: 'restricted calls',
    rule: 'restricted calls',
    watching: 'restricted calls',
    state: 'armed',
  },
  'public.night_round_steps': {
    round_on: '2026-09-29',
    at: '2026-09-28T23:00:00Z',
    tone: 'plain',
    what: 'restricted calls',
    who: 'restricted calls',
    say: 'restricted calls',
  },
  'public.outage_runs': {
    outage_id: randomUUID(),
    attempt_id: randomUUID(),
    run_id: randomUUID(),
    task_id: randomUUID(),
    reactivated: false,
  },
  'public.live_corrections': {
    party_id: randomUUID(),
    task_id: randomUUID(),
    requested_by_actor_id: randomUUID(),
    requested_by_person_id: randomUUID(),
    target_path: 'src/pages/about.md',
    word: 'friendly',
    replacement: 'welcoming',
    page_url: 'https://agency.example/about/',
    // #1693: pinned in the forms the storage checks, as a row from before the locate was.
    pre_image_digest: `sha256:${'ab'.repeat(32)}`,
    base_revision: 'c0'.repeat(20),
    seam: 'seam-seed',
    version_id: randomUUID(),
    version_digest: `sha256:${'cd'.repeat(32)}`,
    state: 'requested',
    located_at: '2026-10-19T00:00:00Z',
  },
  // C80: a client's site and one page of it; nothing the journey does binds one. Each names
  // its holder (R6) as its trigger keeps it, for the prefixes that have the column.
  'public.party_sites': {
    party_id: SEED_PARTY,
    holder: SEED_PARTY,
    default_branch: 'main',
    changed_by_actor_id: randomUUID(),
  },
  'public.party_site_pages': {
    party_id: SEED_PAGE_PARTY,
    holder: SEED_PAGE_PARTY,
    page_url: 'https://agency.example/about/',
    path: 'src/pages/about.md',
  },
  'public.live_correction_proposals': {
    correction_id: randomUUID(),
    seam_branch: 'seam-seed',
    base_revision: 'rev-1',
    pre_image_blob: 'blob-seed',
    lease_id: randomUUID(),
    fence: 1,
  },
  'public.live_correction_receipts': {
    correction_id: randomUUID(),
    lease_id: randomUUID(),
    fence: 1,
    step: 'publish',
    outcome: 'live',
    observations: {},
  },
  // C35: the journey opens no review; a media review names no page.
  'public.reviews': {
    task_id: randomUUID(),
    kind: 'media',
    opened_by_actor_id: randomUUID(),
    opened_by_person_id: randomUUID(),
  },
  'public.review_revisions': {
    review_id: randomUUID(),
    number: 1,
    digest: 'sha256:seed',
    created_by_actor_id: randomUUID(),
    created_by_person_id: randomUUID(),
  },
  'public.review_captures': {
    revision_id: randomUUID(),
    width: 1480,
    asked_by_actor_id: randomUUID(),
    asked_by_person_id: randomUUID(),
  },
  // #2351: the journey asks no delete.
  'public.task_delete_requests': {
    task_id: randomUUID(),
    reason: 'seed',
    requested_by_actor_id: randomUUID(),
    requested_for_person_id: randomUUID(),
    requested_at: '2026-11-01T00:00:00Z',
    expires_at: '2026-11-08T00:00:00Z',
  },
  // U89: the journey uploads no media; one started upload.
  'public.media_store_install': {
    bucket: 'review-media',
    hint: 'oc',
    reported_location: 'oc',
    abort_incomplete_days: 7,
    read_at: '2026-12-10T00:00:00Z',
  },
  'public.review_media_assets': {
    review_id: randomUUID(),
    planned_revision_id: randomUUID(),
    kind: 'video',
    declared_type: 'video/mp4',
    declared_bytes: 4,
    declared_digest: `sha256:${'0'.repeat(64)}`,
    object_key: 'seed',
    upload_id: 'seed',
    created_by_actor_id: randomUUID(),
    created_by_person_id: randomUUID(),
  },
  // C35: the journey lands no picture; one stored object of four bytes.
  'public.storage_objects': { digest: SEED_DIGEST, byte_count: 4, body: '\\x73656564' },
  // C57: the journey files no change request.
  'public.review_change_requests': {
    review_id: randomUUID(),
    comment_id: randomUUID(),
    task_id: randomUUID(),
    request_text: 'seed',
    proposed_by_actor_id: randomUUID(),
    proposed_by_person_id: randomUUID(),
  },
  // Docs: the journey files no folder or page; one of each, and the page's first version.
  'public.docs_folders': { name: 'seed', created_by_actor_id: randomUUID() },
  'public.docs_pages': {
    folder_id: randomUUID(),
    title: 'seed',
    body: '',
    version: 1,
    created_by_actor_id: randomUUID(),
    updated_by_actor_id: randomUUID(),
  },
  'public.docs_page_versions': {
    page_id: randomUUID(),
    number: 1,
    title: 'seed',
    body: '',
    actor_id: randomUUID(),
  },
  // C35-X: the journey carries no pin; one lost carry between made-up revisions.
  'public.review_pin_carries': {
    review_id: randomUUID(),
    comment_id: randomUUID(),
    from_revision_id: randomUUID(),
    to_revision_id: randomUUID(),
    state: 'lost',
    lease_id: randomUUID(),
    fence: 1,
    operation_id: randomUUID(),
    carried_by_actor_id: randomUUID(),
  },
  // C35-X: the journey decides no review and records no Astra review of one.
  'public.review_astra_reviews': {
    review_id: randomUUID(),
    revision_id: randomUUID(),
    digest: 'sha256:seed',
    verdict: 'approve',
    review: 'seed',
    recorded_by_actor_id: randomUUID(),
    recorded_by_person_id: randomUUID(),
  },
  'public.review_decisions': {
    review_id: randomUUID(),
    revision_id: randomUUID(),
    digest: 'sha256:seed',
    response: 'approve',
    author_person_id: randomUUID(),
    decided_by_actor_id: randomUUID(),
    decided_by_person_id: randomUUID(),
  },
  // C80: nothing the journey does asks a revert.
  'public.live_correction_revert_asks': {
    correction_id: randomUUID(),
    asked_by_actor_id: randomUUID(),
    asked_by_person_id: randomUUID(),
  },
  // R5: Astra's review of a correction; the journey records none.
  'public.live_correction_reviews': {
    correction_id: randomUUID(),
    version_digest: 'sha256:seed',
    verdict: 'approve',
    review: 'seed',
    recorded_by_actor_id: randomUUID(),
    recorded_by_person_id: randomUUID(),
  },
  // #1666: the journey keeps no reply in a chat opened on no task, so no snapshot.
  'public.conversation_reply_snapshots': { message_id: randomUUID(), created: 1 },
  'public.conversation_reply_targets': {
    message_id: randomUUID(),
    position: 1,
    task_id: randomUUID(),
    revision: 0,
  },
  // The journey records no check (MP-6-1); the row is written with foreign
  // keys off, as every reference row is.
  // The journey revises no run's state (MP-6-2).
  'public.run_states': {
    run_id: randomUUID(),
    task_id: randomUUID(),
    version: 1,
    knowledge: [],
    unknowns: [],
    revised_by_actor_id: randomUUID(),
  },
  // The journey stops no attempt (#1623 R1): one outcome, written with foreign keys off.
  'public.run_outcomes': {
    attempt_id: randomUUID(),
    planned_run_id: randomUUID(),
    outcome: 'cancelled',
    end_code: 'TOOL_REFUSED',
    recorded_by: randomUUID(),
  },
  // The journey launches nothing (Launch from the task).
  'public.task_launches': {
    task_id: randomUUID(),
    agent_actor_id: randomUUID(),
    delegation_id: randomUUID(),
    launched_by_actor_id: randomUUID(),
  },
  'public.run_checks': {
    task_id: randomUUID(),
    run_id: randomUUID(),
    version_id: randomUUID(),
    lease_id: randomUUID(),
    attempt_id: randomUUID(),
    actor_id: randomUUID(),
    fence: 1,
    name: 'restricted calls seed',
    outcome: 'passed',
  },
  // The journey holds no conversation (AW-03).
  'public.conversations': {
    owner_actor_id: randomUUID(),
    owner_person_id: randomUUID(),
    title: 'restricted calls seed',
  },
  // #1531: no journey step carries a call.
  'public.conversation_agent_members': {
    conversation_id: randomUUID(),
    agent_actor_id: randomUUID(),
    added_by_actor_id: randomUUID(),
    joined_at: new Date(0),
    left_at: new Date(0),
  },
  'public.model_call_carriers': { call_id: randomUUID(), agent_actor_id: randomUUID() },
  'public.conversation_messages': {
    conversation_id: randomUUID(),
    role: 'person',
    author_actor_id: randomUUID(),
    body: 'restricted calls seed',
  },
  'public.conversation_wrap_ups': {
    conversation_id: randomUUID(),
    version: 1,
    written_by_operation: 'conversation.wrap_up',
    code_revision: 'seed',
    request_quotation: 'restricted calls seed',
    items: [{}, {}, {}, {}, {}, {}, {}],
    left_open: [],
    activity_through: new Date(),
  },
  // AW-02: nothing writes a pin before AW-04's plan accept.
  'public.run_definition_pins': {
    run_id: randomUUID(),
    ref_kind: 'bootstrap_file',
    path: 'skills/seed.md',
    content_digest: SEED_DIGEST,
    content_size: 4,
    read_at: '2026-09-30T00:00:00Z',
    manifest: [],
    manifest_digest: SEED_DIGEST,
    pinned_by_actor_id: randomUUID(),
  },
  // AW-04: nothing binds a plan before a plan accept.
  'public.plan_records': {
    id: randomUUID(),
    gate_id: randomUUID(),
    decision_id: randomUUID(),
    run_id: randomUUID(),
    plan_text: 'restricted calls seed',
    text_digest: SEED_DIGEST,
    record: { steps: [] },
    record_digest: SEED_DIGEST,
    bound_by_actor_id: randomUUID(),
  },
  // AW-08: no output is handed back for review before a plan's work runs.
  'public.reviewed_outputs': {
    version_id: randomUUID(),
    lineage_id: randomUUID(),
    lease_id: randomUUID(),
  },
  // AW-04 (U10): no planning reply is priced before a cap is set.
  'public.planning_envelopes': {
    cap_id: randomUUID(),
    conversation_id: randomUUID(),
    owner_person_id: randomUUID(),
  },
  'public.bootstrap_reads': {
    run_id: randomUUID(),
    sequence: 1,
    path: 'skills/seed.md',
    content_digest: SEED_DIGEST,
    content_size: 4,
    is_entry: true,
  },
  // AW-05: nothing raises an ask before a run reaches its ceiling.
  'public.budget_asks': {
    run_id: randomUUID(),
    reservation_id: randomUUID(),
    lease_id: randomUUID(),
    decision_id: randomUUID(),
    ask_number: 1,
    kind: 'stop',
    ceiling_minor: 400,
    spent_minor: 0,
    currency: 'AUD',
  },
  // AW-05: nothing answers a stop that was never raised.
  'public.budget_approvals': {
    ask_id: randomUUID(),
    run_id: randomUUID(),
    person_id: randomUUID(),
    actor_id: randomUUID(),
    amount_minor: 300,
    currency: 'AUD',
  },
  'public.budget_answers': {
    ask_id: randomUUID(),
    run_id: randomUUID(),
    kind: 'end',
    first_person_id: randomUUID(),
  },
  // AW-13: nothing starts the exporter on the journey.
  'public.trace_export_cursors': {},
  'public.trace_export_gaps': { code: 'target_unreachable', events: 1 },
  'public.trace_expiry_batches': { window_days: 30, runs: 1, expired_run_ids: [randomUUID()] },
  'public.trace_expiry_asks': { run_id: randomUUID(), after_tx: '1', after_id: randomUUID() },
  'public.bootstrap_bytes': {
    content_digest: SEED_DIGEST,
    content_size: 4,
    bytes: '\\x73656564',
  },
  // 0078: no journey step logs time yet.
  'public.time_entries': {
    task_id: randomUUID(),
    person_id: randomUUID(),
    actor_id: randomUUID(),
    started_at: '2026-09-30T00:00:00.000Z',
    ended_at: '2026-09-30T00:01:00.000Z',
    minutes: 1,
    ad_hoc: false,
    source: 'log',
  },
  // 0081: no journey step tags a task yet.
  'public.tags': { name: 'a tag', actor_id: randomUUID() },
  'public.task_tags': { task_id: randomUUID(), tag_id: randomUUID(), actor_id: randomUUID() },
  // 0042: nothing in the journey raises an inbox item yet (INB-1b does).
  'public.inbox_items': {
    recipient_person_id: randomUUID(),
    subject_record_id: randomUUID(),
    reason: 'assignment',
    fact_kind: 'record',
    fact_id: randomUUID(),
  },
  'public.inbox_attention': { item_id: randomUUID(), person_id: randomUUID() },
  'public.inbox_delivery_attempts': { item_id: randomUUID(), channel: 'in_app', state: 'asked' },
  // 0049 (C59): no journey enrols a second factor.
  'public.second_factors': {
    person_id: randomUUID(),
    subject_digest: SEED_DIGEST,
    provider: 'supabase',
    provider_factor_id: 'restricted-calls-seed',
  },
  // 0050 (C55): no journey records a privacy incident.
  'public.privacy_incidents': {
    what_happened: 'restricted calls seed',
    found_at: new Date(),
    found_by: 'seed',
    affected: 'nobody',
    information_kinds: ['other'],
    recorded_by_actor: randomUUID(),
  },
  // 0051 (C81): no journey drafts a legal document version.
  'public.legal_document_versions': {
    document: 'breach-runbook',
    version: '0.1',
    body: 'restricted calls seed',
    body_digest: '',
    drafted_by_actor: randomUUID(),
  },
  // 0052 (C81): no journey sets a register row.
  'public.overseas_services': {
    service: 'restricted calls seed',
    receives: 'nothing',
    stored_where: 'nowhere',
    trains_on_it: 'no',
    contract: 'none',
    to_confirm: false,
    in_use: true,
    updated_by_actor: randomUUID(),
  },
  // 0053 (C81): no journey sets a data class.
  'public.data_classes': {
    data_class: 'restricted calls seed',
    purpose: 'nothing',
    disclosures: 'no one',
    retention: 'a day',
    deletion: 'deleted',
    in_use: true,
    updated_by_actor: randomUUID(),
  },
  // 0054 (API-2): no journey issues an agent credential.
  'public.agent_credentials': {
    agent_actor_id: randomUUID(),
    issued_by_person_id: randomUUID(),
    issued_by_actor_id: randomUUID(),
    purpose: 'restricted calls seed',
    scope: ['task:read'],
    credential_hash: '0'.repeat(64),
    credential_scheme: 'hmac-sha256-v1',
    credential_key_id: 'seed',
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
  },
  // The operator's provider declaration, read-only to application roles.
  'public.agent_model_bindings': {
    agent_actor_id: randomUUID(),
    provider: 'claude',
    operator_person_id: randomUUID(),
  },
  // 0055 (C32): no journey makes a client.
  'public.clients': {
    name: `restricted calls seed ${randomUUID()}`,
    created_by_actor_id: randomUUID(),
  },
  // C41-A (20261005200007): no journey starts an onboarding.
  'public.onboardings': {
    client_id: randomUUID(),
    template_key: 'restricted-calls',
    template_version: 1,
    started_by_actor_id: randomUUID(),
  },
  'public.onboarding_steps': {
    onboarding_id: randomUUID(),
    step_key: 'restricted-calls',
    task_id: randomUUID(),
    position: 0,
    phase: 'restricted calls',
    kind: 'agent',
    state: 'ready',
  },
  // C60: no journey records a client's written request.
  'public.client_model_requests': {
    client_id: randomUUID(),
    requested_by: 'restricted calls seed',
    requested_on: '2026-10-01',
    request_link: 'https://files.example.test/seed.pdf',
    providers: ['replay'],
    outcome: 'applied',
    recorded_by_actor: randomUUID(),
  },
  // 20261006080000 (MP-14-10a): no journey graduates a class or files a mandate.
  'public.graduation_classes': {
    client_id: randomUUID(),
    action_class: 'social.post',
    class_label: 'Social posts',
    earned: 'none',
  },
  'public.standing_mandates': {
    client_id: randomUUID(),
    classes: ['social.post'],
    refuses: true,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    label: 'restricted calls seed',
    authored_by_actor_id: randomUUID(),
  },
  'public.standing_mandate_drafts': {
    client_id: randomUUID(),
    draft_id: randomUUID(),
    mandate_id: randomUUID(),
  },
  // 0056 (C58): no journey ends a person's access.
  'public.access_endings': {
    person_id: randomUUID(),
    login_id: randomUUID(),
    ended_by_actor_id: randomUUID(),
  },
  // 20261005235557 (C59): no journey resets a factor.
  'public.factor_resets': {
    person_id: randomUUID(),
    login_id: randomUUID(),
    reset_by_actor_id: randomUUID(),
    provider_factor_id: 'restricted-calls-seed',
  },
  // 0057 (C58): no journey here signs out.
  'public.ended_sessions': {
    person_id: randomUUID(),
    session_id: randomUUID(),
    reason: 'sign_out',
  },
  'public.staff_profiles': {
    person_id: randomUUID(),
    pronunciation: '',
    about: '',
    time_zone: 'Australia/Brisbane',
  },
  'public.person_availability': {
    person_id: randomUUID(),
    state: 'away',
    reason: 'restricted calls seed',
  },
  // 0067: nothing in the journey saves a preference yet.
  'public.person_preferences': { person_id: randomUUID(), key: 'appearance', value: '"dark"' },
  // Automations (C33, 20261005003850): the journey releases and fires none.
  'public.automation_definitions': {
    kind: 'automation',
    name: 'restricted calls',
    created_by_actor_id: randomUUID(),
  },
  'public.definition_versions': {
    definition_id: randomUUID(),
    number: 1,
    content_digest: 'a'.repeat(64),
    content_size: 0,
    inputs: [],
    operations: [],
    modes: ['manual'],
    released_by_actor_id: randomUUID(),
  },
  'public.activations': {
    definition_id: randomUUID(),
    version_id: randomUUID(),
    mode: 'manual',
    changed_by_actor_id: randomUUID(),
  },
  'public.activation_occurrences': {
    activation_id: randomUUID(),
    version_id: randomUUID(),
    due_at: '2026-09-29T00:00:00Z',
    outcome: 'activation_off',
  },
  // Standing approvals (C52-A, 20261005193201): the journey adopts, revokes and dispatches none.
  'public.standing_approvals': {
    activation_id: randomUUID(),
    definition_id: randomUUID(),
    version_id: randomUUID(),
    previous_version_id: randomUUID(),
    act: 'adopted',
    sequence: 2,
    decided_by_actor_id: randomUUID(),
  },
  'public.standing_approval_revocations': {
    approval_id: randomUUID(),
    revoked_by_actor_id: randomUUID(),
  },
  'public.occurrence_dispatches': {
    occurrence_id: randomUUID(),
    outcome: 'activation_off',
  },
  // 20261006074341: nothing in the journey opens a team conversation (C71-D).
  'public.chat_reactions': { message_id: randomUUID(), person_id: randomUUID(), emoji: '👍' },
  'public.team_conversation_members': { conversation_id: randomUUID(), person_id: randomUUID() },
  // 20261229100000: the journey marks no task's messages read.
  'public.task_read_marks': {
    task_id: randomUUID(),
    person_id: randomUUID(),
    internal_read_at: new Date().toISOString(),
  },
  // WF-1: the journey charts no map.
  'public.map_components': {
    map_id: randomUUID(),
    kind: 'destination',
    body: 'restricted calls seed',
    position: 1,
    created_version: 1,
  },
  'public.map_versions': {
    map_id: randomUUID(),
    version: 1,
    changed: [randomUUID()],
    actor_id: randomUUID(),
  },
  'public.map_summaries': {
    map_id: randomUUID(),
    version: 1,
    open_tickets: 0,
    closed_tickets: 0,
    fog: 0,
    out_of_scope: 0,
  },
  'public.map_frontier': { map_id: randomUUID(), ticket_id: randomUUID(), position: 1 },
  // C39-T: nothing on the journey invites anyone.
  'public.invitations': {
    person_id: randomUUID(),
    role_key: 'member',
    address: 'invitee@example.test',
    expires_at: '2099-01-01T00:00:00Z',
    created_by_actor_id: randomUUID(),
  },
  'public.enrolment_tokens': {
    invitation_id: randomUUID(),
    token_hash: '0'.repeat(64),
    expires_at: '2099-01-01T00:00:00Z',
  },
  'public.invitation_delivery_attempts': {
    invitation_id: randomUUID(),
    token_id: randomUUID(),
    state: 'asked',
  },
  'public.login_provisions': { invitation_id: randomUUID(), login_id: randomUUID() },
  // Nothing on the journey makes a login, so none owes a first-password link.
  'public.first_password_links': { provision_id: randomUUID(), login_id: randomUUID() },
  'public.first_password_link_attempts': { token_id: randomUUID(), state: 'asked' },
  // C40B: nothing on the journey asks for a password reset.
  'public.password_reset_tokens': {
    login_id: randomUUID(),
    token_hash: '0'.repeat(64),
    created_at: '2099-01-01T00:00:00Z',
    expires_at: '2099-01-01T00:10:00Z',
  },
  // #3207: nothing on the journey asks for a password-recovery link.
  'public.password_reset_requests': {
    login_id: randomUUID(),
    address: 'recovery@example.test',
    requested_at: '2099-01-01T00:00:00Z',
  },
  // The cloud mail outbox: nothing on the journey queues a mail job. An owner-test job needs no
  // source or token; a delivered one holds no ciphertext (mail_job_payload_retention).
  'ops.mail_jobs': {
    kind: 'owner_test',
    recipient_class: 'owner_test',
    worker_actor_id: randomUUID(),
    address_digest: '0'.repeat(64),
    payload_digest: '0'.repeat(64),
    state: 'delivered',
    expires_at: '2099-01-01T00:00:00Z',
  },
  // AW-08: only the agent login tool writes an act, and the journey never runs it.
  'ops.agent_login_acts': {
    agent_actor_id: randomUUID(),
    act: 'make',
    generation: 1,
    custody_item: 'restricted calls seed',
    phase: 'reserved',
    operator_person_id: randomUUID(),
  },
  // #3417: only the staff tool writes a receipt, and the journey never runs it.
  'ops.staff_provisions': {
    kind: 'admit',
    display_name: 'restricted calls seed',
    granted_by_person_id: randomUUID(),
    granted_by_actor_id: randomUUID(),
    phase: 'reserved',
  },
};

type Reference = ReadonlyMap<string, readonly Record<string, unknown>[]>;

/**
 * Own rows per tenant table but `businesses`, from a world walked through the
 * journey. Several per table, because an earlier prefix can carry a narrower
 * check than the full schema, and the first row that meets it is the one used.
 */
async function referenceRows(): Promise<Reference> {
  const world = await createWorld('rcpw');
  try {
    await walkTheOtherLineages(world);
    await callModelOnTheJourney(world, await walkTheJourney(world));
    const rows = new Map(Object.entries(UNREACHED).map(([name, row]) => [name, [row]]));
    for (const table of await catalogueTables(world.db.admin)) {
      if (!table.tenant || table.qualified === 'public.businesses') continue;
      // oxlint-disable-next-line no-await-in-loop
      const own = await world.db.admin.execute<{ j: string }>(
        `select row_to_json(t)::text as j from ${table.qualified} t
          where business_id = $1 order by 1 limit 20`,
        [world.alpha],
      );
      if (own.length > 0) {
        rows.set(
          table.qualified,
          own.map((row) => JSON.parse(row.j) as Record<string, unknown>),
        );
      }
    }
    return rows;
  } finally {
    await world.close();
  }
}

/** Runs `text` as the owner with triggers and foreign keys off, returning the row count. */
const asOwner = async (
  admin: AdminConnection,
  text: string,
  parameters: readonly unknown[],
): Promise<number> =>
  await admin.transaction(async (execute) => {
    await execute('set local session_replication_role = replica');
    return (await execute(text, parameters)).length;
  });

/**
 * Writes the reference row once per business into every tenant table at this
 * prefix but `businesses`, with the columns the table has here; the rest take
 * their defaults. Returns the tables it could not seed, with the reason.
 */
async function seedPrefix(
  admin: AdminConnection,
  tables: readonly CatalogueTable[],
  reference: Reference,
  businesses: readonly string[],
): Promise<readonly string[]> {
  const unseeded: string[] = [];
  for (const table of tables) {
    if (!table.tenant || table.qualified === 'public.businesses') continue;
    const rows = reference.get(table.qualified) ?? [];
    if (rows.length === 0) {
      unseeded.push(`${table.qualified}: no reference row`);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop
    const present = await admin.execute<{ name: string }>(
      `select attname as name from pg_attribute
        where attrelid = $1::regclass and attnum > 0 and not attisdropped
          and attgenerated = '' and attidentity <> 'a'`,
      [table.qualified],
    );
    const names = present.map((column) => column.name);
    for (const business of businesses) {
      let reason = '';
      for (const seed of rows) {
        const row = { ...seed, ...installationUnique(table.qualified, business) };
        const columns = names
          .filter((name) => name in row || name === 'id' || name === 'business_id')
          .map((name) => `"${name}"`)
          .join(', ');
        const values = clientReferencePrefixJson(table.qualified, row, business);
        try {
          // oxlint-disable-next-line no-await-in-loop
          await asOwner(
            admin,
            `insert into ${table.qualified} (${columns})
               select ${columns} from json_populate_record(null::${table.qualified}, $1::text::json)`,
            [values],
          );
          reason = '';
          break;
        } catch (error) {
          reason = error instanceof Error ? error.message : String(error);
        }
      }
      if (reason !== '') unseeded.push(`${table.qualified}: ${reason}`);
    }
  }
  return unseeded;
}

const CALLERS: readonly CallerName[] = [
  'login in the wrapper, own tenant',
  'login in the wrapper, other tenant',
  'login outside the wrapper',
  'application group outside the wrapper',
  'outsider in the wrapper',
  'outsider outside the wrapper',
  'worker',
];

/** An update of `on`, by anyone and of any number of rows, that also deletes the other business's row of `into`. */
const plantedTrigger = (on: string, into: string, other: string): readonly string[] => [
  `create function planted.also_writes() returns trigger language plpgsql
     security definer set session_replication_role = replica as $$
     begin delete from ${into} where business_id = '${other}'; return null; end $$`,
  `create trigger planted_also_writes before update on ${on}
     for each statement execute function planted.also_writes()`,
];

/** A function refused to all but the owner that answers one row, as expected, and does `write`. */
const plantedFunction = (write: string): readonly string[] => [
  `create function ops.a_planted_function() returns boolean language sql as $$ ${write}; select true $$`,
  'revoke execute on function ops.a_planted_function() from public',
];

/** 0086 grants the first column update; the tables and the stamp the rows name are older. */
const WATCH_ROWS_FROM = '0086';

/** The rows: a write planted beside a call that answers as expected, and the line that finds it. */
const WATCH_ROWS: readonly {
  readonly name: string;
  readonly plant: (other: string) => readonly string[];
  readonly tables: readonly string[];
  readonly functions: readonly string[];
  readonly wrong: readonly string[];
}[] = [
  {
    name: 'by a table call, into a table before it',
    plant: (other) => plantedTrigger('public.records', 'public.actors', other),
    tables: ['public.actors', 'public.records', 'public.time_entries'],
    functions: [],
    wrong: ['public.actors changed over the table calls'],
  },
  {
    name: 'by a table call, into a table after it',
    plant: (other) => plantedTrigger('public.records', 'public.time_entries', other),
    tables: ['public.actors', 'public.records', 'public.time_entries'],
    functions: [],
    wrong: ['public.time_entries changed over the table calls'],
  },
  {
    name: 'by a column update',
    plant: (other) => plantedTrigger('public.planned_runs', 'public.actors', other),
    tables: [],
    functions: [],
    wrong: ['public.actors changed over the column updates'],
  },
  {
    name: 'by a function',
    plant: (other) => plantedFunction(`delete from public.actors where business_id = '${other}'`),
    tables: [],
    functions: ['ops.a_planted_function'],
    wrong: ['public.actors changed over the function calls'],
  },
  {
    name: 'by a function, into the table another is meant to write',
    plant: () =>
      plantedFunction(`insert into ops.last_tested_restore as t (one, at) values (true, 'epoch')
        on conflict (one) do update set at = t.at - interval '1 minute'`),
    tables: [],
    functions: ['ops.a_planted_function', 'ops.record_tested_restore'],
    wrong: [
      'ops.last_tested_restore changed over the function calls before ops.record_tested_restore by the owner',
    ],
  },
  {
    name: 'by the function that is meant to write it, for a caller who is not the owner',
    plant: () => [
      `grant usage on schema ops to ${WORKER_ROLE}`,
      `grant execute on function ops.record_tested_restore() to ${WORKER_ROLE}`,
    ],
    tables: [],
    functions: ['ops.record_tested_restore'],
    wrong: [
      'ops.record_tested_restore() call worker: rows 1, expected denied',
      'ops.last_tested_restore changed over the function calls before ops.record_tested_restore by the owner',
    ],
  },
];

/** That the parts share the prefixes out whole: run once, in part 1. */
function everyPrefixOnce(): void {
  it('every prefix is proved in exactly one of the parts and the parts the shard plan names', () => {
    const plan = JSON.parse(readFileSync('tests/db/shard-plan.json', 'utf8')) as {
      readonly parts: Readonly<Record<string, number>>;
    };
    const count = PREFIX_PARTS;
    const parts = PART_FILES.flatMap((file, i) => {
      const mine = onDisk.filter((_, at) => inPart(at, { index: i + 1, count }));
      const subs = plan.parts[file] ?? 1;
      return Array.from({ length: subs }, (__, j) =>
        mine
          .filter((_, rank) => inPart(rank, { index: j + 1, count: subs }))
          .map(({ version }) => version),
      );
    });
    expect(count).toBeGreaterThan(1);
    expect(parts.flat().toSorted()).toStrictEqual(onDisk.map(({ version }) => version).toSorted());
    expect(parts.reduce((sum, part) => sum + part.length, 0)).toBe(onDisk.length);
  });
}

/** That the suite reads the migrations from disk: run once, in part 1, beside a database. */
function readsEveryMigration(): void {
  // Read from the directory, not counted here, so the next migration is covered
  // with no edit to this suite (docs/local/DATA.md, "A new migration extends the
  // proof by itself").
  it('reads every migration on disk, 0001 up with no gap then UTC timestamps, and covers each', () => {
    expect(onDisk.map((migration) => `${migration.version}.sql`)).toStrictEqual(
      readdirSync('migrations')
        .filter((name) => name.endsWith('.sql'))
        .toSorted(),
    );
    const ids = onDisk.map(({ version }) => version.slice(0, version.indexOf('_')));
    const numbered = ids.filter((id) => id.length === 4);
    expect(numbered).toStrictEqual(
      Array.from({ length: numbered.length }, (_, i) => String(i + 1).padStart(4, '0')),
    );
    expect(ids.slice(numbered.length).filter((id) => !/^\d{14}$/u.test(id))).toStrictEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
  });
}

/**
 * Part `index` of PREFIX_PARTS, which one test file runs: it applies every migration in
 * order and proves only its share of the prefixes. Part 1 also runs the two whole-suite checks.
 */
export function describeRestrictedPrefixes(index: number): void {
  const part = { index, count: PREFIX_PARTS };
  if (index === 1) everyPrefixOnce();
  describe.skipIf(serverUrl === undefined)('I06/M02: restricted calls at every prefix', () => {
    if (index === 1) readsEveryMigration();
    proveThePart(part);
  });
}

/** The prefixes of one part, each proved against every caller after its migration. */
function proveThePart(part: { readonly index: number; readonly count: number }): void {
  let db: EmptyDatabase;
  let callers: Callers;
  let reference: Reference;
  const alpha = randomUUID();
  const bravo = randomUUID();
  const counts: string[] = [];

  beforeAll(async () => {
    reference = await referenceRows();
    db = await createEmptyDatabase({ part: 'rcp' });
    callers = openCallers(db, { own: alpha, other: bravo });
  }, 180_000);

  /** The two businesses every later prefix holds, written once `businesses` exists (0001). */
  const openBusinesses = async (): Promise<void> => {
    for (const id of [alpha, bravo]) {
      // oxlint-disable-next-line no-await-in-loop
      await db.admin.execute(
        `insert into public.businesses (business_id, id, key, name) values ($1, $1, $2, $2)`,
        [id, `b${id.slice(0, 8)}`],
      );
    }
  };

  // The next migration this database has not applied.
  let applied = 0;
  /** Apply, one at a time, the migrations before `index` that another part proves. */
  const catchUpTo = async (index: number): Promise<void> => {
    for (const migration of onDisk.slice(applied, index)) {
      // oxlint-disable-next-line no-await-in-loop
      await applyMigrations(db.admin, onDisk.slice(0, onDisk.indexOf(migration) + 1));
      // oxlint-disable-next-line no-await-in-loop
      if (migration.version.startsWith('0001')) await openBusinesses();
    }
    applied = index + 1;
  };

  afterAll(async () => {
    tally('prefix counts', counts);
    await callers?.close();
    await db?.drop();
  });

  /** Applies `migration`, the index-th on disk, holds the prefix to the harness's rules and opens the callers. */
  const standAt = async (index: number, migration: (typeof onDisk)[number]): Promise<void> => {
    // The runner refuses while this database has other sessions, and the
    // callers hold some from the prefix before. Closed for the migration and
    // opened again on the new prefix.
    await callers.close();
    await db.closeSessions();
    await catchUpTo(index);
    // oxlint-disable-next-line no-await-in-loop
    const [proof] = await proveEachPrefix(db, [migration], onDisk.slice(0, index));
    callers = openCallers(db, { own: alpha, other: bravo });
    expect(proof?.version).toBe(migration.version);
    if (proof !== undefined && proof.findings.length > 0) expect(describePrefix(proof)).toBe('');
    if (migration.version.startsWith('0001')) await openBusinesses();
  };

  /**
   * The contract's answers to every caller at the prefix `migration` ends, on every table and
   * function, with nothing wrong. A row asks `only` some of them and expects `only.wrong`; every
   * table is watched either way.
   */
  const answersAt = async (
    migration: (typeof onDisk)[number],
    only?: { tables: readonly string[]; functions: readonly string[]; wrong: readonly string[] },
  ): Promise<void> => {
    // Roles belong to the cluster; the full-schema suite classifies all of them.
    const workerExists =
      (await db.admin.execute('select 1 from pg_roles where rolname = $1', [WORKER_ROLE]))
        .length === 1;
    const activeCallers = CALLERS.filter((caller) => caller !== 'worker' || workerExists);

    // The live links view runs as its owner under the table's row security: restricted-calls walks it.
    const tables = (await catalogueTables(db.admin)).filter((table) => table.kind === 'r');
    const functions = await catalogueFunctions(db.admin);
    const wrong: string[] = [...(await seedPrefix(db.admin, tables, reference, [alpha, bravo]))];
    const asked = tables.filter((table) => only?.tables.includes(table.qualified) ?? true);
    const watch = await watchEveryTable(db.admin, tables);
    let calls = 0;
    let populated = 0;

    for (const table of asked) {
      // oxlint-disable-next-line no-await-in-loop
      const own = await ownRows(db.admin, table, alpha);
      if (table.tenant && own > 0) populated += 1;
      // One checksum opens the table and one closes each call: the one that closes a call opens the
      // next, as only reads run between them. Were anything written there, the next call would show it.
      // oxlint-disable-next-line no-await-in-loop
      let before = await fingerprint(db.admin, table.qualified);
      for (const operation of OPERATIONS) {
        const text = statementFor(table, operation);
        for (const caller of activeCallers) {
          // oxlint-disable-next-line no-await-in-loop
          const outcome = await callers.call(caller, text, table.tenant ? [alpha] : []);
          // oxlint-disable-next-line no-await-in-loop
          const after = await fingerprint(db.admin, table.qualified);
          calls += 1;
          const expected = expectedOutcome(caller, table, operation, own, migration.version);
          const line = `${table.qualified} ${operation} ${caller}: ${describeOutcome(outcome)}`;
          if (!meets(expected, outcome)) wrong.push(`${line}, expected ${expected}`);
          if (before !== after) wrong.push(`${line}, the table changed`);
          before = after;
        }
      }
      // oxlint-disable-next-line no-await-in-loop
      const row = table.tenant ? await ownRowJson(db.admin, table, alpha) : undefined;
      if (row === undefined) continue;
      const finding = copyRowFinding(table, row);
      if (finding !== undefined) {
        wrong.push(`${table.qualified} insert copy: ${finding}`);
        continue;
      }
      for (const caller of activeCallers.slice(1)) {
        // oxlint-disable-next-line no-await-in-loop
        const outcome = await callers.call(caller, copyStatement(table), [row]);
        // oxlint-disable-next-line no-await-in-loop
        const after = await fingerprint(db.admin, table.qualified);
        calls += 1;
        const expected = expectedOutcome(caller, table, 'insert', 0, migration.version, true);
        const line = `${table.qualified} insert copy ${caller}: ${describeOutcome(outcome)}`;
        if (!meets(expected, outcome)) wrong.push(`${line}, expected ${expected}`);
        if (before !== after) wrong.push(`${line}, the table changed`);
        before = after;
      }
    }

    wrong.push(
      ...(await watch.look('table calls')),
      ...(await columnUpdateFindings(db.admin, callers, activeCallers, alpha, migration.version)),
      ...(await watch.look('column updates')),
    );

    for (const fn of functions) {
      if (only?.functions.includes(fn.qualified) === false) continue;
      for (const caller of [...activeCallers, 'owner'] as const) {
        // oxlint-disable-next-line no-await-in-loop
        const unmeantBefore = await watch.before(fn.qualified, caller);
        // oxlint-disable-next-line no-await-in-loop
        const outcome = await callers.call(caller, callFor(fn));
        // oxlint-disable-next-line no-await-in-loop
        const unmeantAfter = await watch.after(fn.qualified, caller);
        wrong.push(...unmeantBefore, ...unmeantAfter);
        calls += 1;
        const runs =
          caller === 'owner' ||
          (APPLICATION_CALLERS.has(caller) && APPLICATION_EXECUTES.includes(fn.qualified));
        const answer = SET_ANSWERS.includes(fn.qualified) ? 'rows 0' : 'rows 1';
        const expected = runs ? (fn.trigger ? 'trigger-only' : answer) : 'denied';
        if (describeOutcome(outcome) !== expected) {
          wrong.push(
            `${fn.signature} call ${caller}: ${describeOutcome(outcome)}, expected ${expected}`,
          );
        }
      }
    }

    wrong.push(...(await watch.look('function calls')));

    counts.push(
      [
        only === undefined ? migration.version : `${migration.version} row`,
        `tables=${String(tables.length)}`,
        `tenant=${String(tables.filter((table) => table.tenant).length)}`,
        `populated=${String(populated)}`,
        `functions=${String(functions.length)}`,
        `definers=${String(functions.filter((fn) => fn.definer).length)}`,
        `callers=${String(activeCallers.length)}`,
        `worker=${workerExists ? 'called' : 'absent'}`,
        `calls=${String(calls)}`,
      ].join('\t'),
    );
    // The seed rows go before the next migration, which never saw them.
    for (const table of tables) {
      if (!table.tenant || table.qualified === 'public.businesses') continue;
      // oxlint-disable-next-line no-await-in-loop
      await asOwner(db.admin, `delete from ${table.qualified} where business_id = any($1)`, [
        [alpha, bravo],
      ]);
    }
    expect(wrong).toStrictEqual(only?.wrong ?? []);
    // Every tenant table holds an own row, so no tenancy read was asked of nothing.
    expect(populated).toBe(asked.filter((table) => table.tenant).length);
    expect(tables.length).toBeGreaterThan(0);
  };

  const proveAfter = async (index: number, migration: (typeof onDisk)[number]): Promise<void> => {
    await standAt(index, migration);
    await answersAt(migration);
  };

  /** A row's prefix, stood at already or, when its own case was left out, now; `plant` goes after. */
  const proveRow = async (
    index: number,
    migration: (typeof onDisk)[number],
    { plant, ...only }: (typeof WATCH_ROWS)[number],
  ): Promise<void> => {
    if (applied <= index) await standAt(index, migration);
    try {
      await db.admin.execute('create schema planted');
      for (const text of plant(bravo)) {
        // oxlint-disable-next-line no-await-in-loop
        await db.admin.execute(text);
      }
      await answersAt(migration, only);
    } finally {
      await db.admin.execute(`drop schema planted cascade;
        drop function if exists ops.a_planted_function();
        revoke all on function ops.record_tested_restore() from ${WORKER_ROLE};
        revoke all on schema ops from ${WORKER_ROLE}`);
    }
  };

  // A case past its timeout is failed but not stopped: its body still holds
  // sessions and seeds rows. Each case waits until every earlier body has ended
  // before it closes sessions and migrates, so a slow prefix fails alone instead
  // of refusing the next migration and seeding its rows twice (#2385).
  const inTurn = oneAtATime();
  const mine = onDisk.flatMap((migration, index) =>
    inPart(index, part) ? [{ index, migration }] : [],
  );
  let rowsPlaced = false;
  for (const [rank, { index, migration }] of mine.entries()) {
    if (!inPart(rank, SUB_PART)) continue;
    it(
      `answers every caller as the contract says after ${migration.version}`,
      () => inTurn(() => proveAfter(index, migration)),
      PREFIX_TIMEOUT,
    );
    // The rows run once, in the first part, at its first prefix that has what they need.
    if (part.index !== 1 || SUB_PART.index !== 1 || rowsPlaced) continue;
    if (!reached(migration.version, WATCH_ROWS_FROM)) continue;
    rowsPlaced = true;
    for (const row of WATCH_ROWS) {
      it(
        `finds a write to any table: ${row.name}`,
        () => inTurn(() => proveRow(index, migration, row)),
        PREFIX_TIMEOUT,
      );
    }
  }
}
