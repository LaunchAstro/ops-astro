// SPDX-License-Identifier: AGPL-3.0-only
//
// The refusal catalogue, pinned as it stood at b483399.
//
// Written before the catalogue was folded into one table (architecture review
// d8746a2, candidate 2), and green before and after. Two things are pinned:
// every registered code with its status and visibility, in register order,
// plus the twenty-four the runtime calls its own; and the exact bytes of one
// refusal from each road a refusal takes to a caller. A refactor that moved a
// status, dropped a code, reordered a fix or renamed a key fails here before
// any caller sees it.
//
// This suite moves the database counter by zero, so it is a unit suite and
// must not be named in `tests/db/named-suites.json`.

import { describe, expect, it } from 'vitest';
import type { Database } from '../../packages/core-records/src/tenancy/database.ts';
import { createApi } from '../../apps/api/app.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { createSupabaseVerifier } from '../../apps/api/auth/supabase.ts';
import { signBearer, TEST_ISSUER, testSignIn } from '../support/sign-in.ts';
import {
  refuse as refuseRuntime,
  SUGGESTED_STATUS,
} from '../../packages/core-runtime/src/refusals.ts';
import { REFUSAL_REGISTER, statusOf } from '../../packages/core-records/src/register.ts';
import {
  asCallerVisible,
  refuseCommand,
  refuseNotFound,
  type CommandRefusal,
} from '../../packages/core-commands/src/commands/refusal.ts';
import { handbackLease } from '../../packages/core-commands/src/commands/tasks-handback.ts';
import { isRefused } from '../../packages/core-commands/src/commands/outcome.ts';
import { refuse as refuseRecords } from '../../packages/core-records/src/records/refusals.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';

/** Every registered code, its HTTP status and its visibility, in register order. */
const CATALOGUE: readonly (readonly [string, number, 'caller' | 'audit'])[] = [
  ['AUTH_UNKNOWN_LOGIN', 401, 'caller'],
  ['AUTH_NO_MEMBERSHIP', 403, 'caller'],
  ['ACTOR_INACTIVE', 403, 'caller'],
  ['AUTH_ACCESS_ENDED', 403, 'caller'],
  ['SCOPE_NOT_GRANTED', 403, 'caller'],
  ['GRANT_WIDENS', 403, 'caller'],
  ['GRANT_DEEPENS', 403, 'caller'],
  ['NOT_FOUND', 404, 'caller'],
  ['FIELD_NOT_SLOTTED', 422, 'caller'],
  ['FIELD_NOT_GROUPABLE', 422, 'caller'],
  ['FIELD_UNKNOWN', 422, 'caller'],
  ['FIELD_NOT_WRITABLE', 422, 'caller'],
  ['VIEW_HOP_LIMIT', 422, 'caller'],
  ['SLOT_RESERVED', 422, 'caller'],
  ['SLOT_TYPE_EXHAUSTED', 422, 'caller'],
  ['SLOT_INDEX_ABSENT', 422, 'caller'],
  ['SLOT_UNKNOWN', 422, 'caller'],
  ['TRANSITION_PROTECTED', 422, 'caller'],
  ['PLACEMENT_IS_DERIVED', 422, 'caller'],
  ['UNIQUE_VALUE_TAKEN', 409, 'caller'],
  ['RETENTION_CLASS_PROTECTED', 403, 'caller'],
  ['OPERATION_ID_REQUIRED', 422, 'caller'],
  ['EXPECTED_REVISION_REQUIRED', 422, 'caller'],
  ['OPERATION_ID_REUSED', 409, 'caller'],
  ['VERSION_STALE', 409, 'caller'],
  ['SOURCE_SPOOFED', 403, 'caller'],
  ['FIELD_VALUE_INVALID', 422, 'caller'],
  ['TRANSITION_NOT_PERMITTED', 409, 'caller'],
  ['CARRIED_TEXT_NAMES_CLIENT', 409, 'caller'],
  ['DEPENDENCY_NOT_LANDED', 501, 'caller'],
  ['COMMAND_BODY_INVALID', 400, 'caller'],
  ['WRONG_BUSINESS', 404, 'audit'],
  ['AUTH_NO_AGENT_IDENTITY', 401, 'caller'],
  ['AUTH_SESSION_EXPIRED', 401, 'caller'],
  ['AUTH_SESSION_IDLE', 401, 'caller'],
  ['AUTH_SECOND_FACTOR_REQUIRED', 401, 'caller'],
  ['STEP_UP_REQUIRED', 403, 'caller'],
  ['FRESH_SIGN_IN_REQUIRED', 403, 'caller'],
  ['FACTOR_ALREADY_ENROLLED', 409, 'caller'],
  ['FACTOR_NOT_ENROLLED', 409, 'caller'],
  ['FACTOR_RESET_REFUSED', 409, 'caller'],
  ['SECOND_FACTOR_INVALID', 422, 'caller'],
  ['SECOND_FACTOR_LOCKED', 429, 'caller'],
  ['PROVIDER_ANSWER_INVALID', 502, 'caller'],
  ['LEGAL_VERSION_EXISTS', 409, 'caller'],
  ['LEGAL_DIGEST_MISMATCH', 409, 'caller'],
  ['LEGAL_ALREADY_APPROVED', 409, 'caller'],
  ['LEGAL_NOT_APPROVED', 409, 'caller'],
  ['LEGAL_ALREADY_PUBLISHED', 409, 'caller'],
  ['LEGAL_VERSION_SUPERSEDED', 409, 'caller'],
  ['LEGAL_REGISTER_CHANGED', 409, 'caller'],
  ['LEGAL_REGISTER_UNCONFIRMED', 409, 'caller'],
  ['CLIENT_LOCKED', 409, 'caller'],
  ['GATE_SHUT', 409, 'caller'],
  ['GATE_ITEM_ALREADY_RECORDED', 409, 'caller'],
  ['INSTALLATION_NOT_READY', 409, 'caller'],
  ['INSTALLATION_MODE_ONE_WAY', 409, 'caller'],
  ['LEGAL_DATA_CLASSES_CHANGED', 409, 'caller'],
  ['BREACH_RUNBOOK_UNPUBLISHED', 409, 'caller'],
  ['BREACH_TEMPLATE_UNFILLED', 409, 'caller'],
  ['CREDENTIAL_SCOPE_WIDENS', 403, 'caller'],
  ['CREDENTIAL_ACTION_EXCLUDED', 403, 'caller'],
  ['CREDENTIAL_MONEY_KEY_EXCLUDED', 403, 'caller'],
  ['CREDENTIAL_ALREADY_REVOKED', 409, 'caller'],
  ['CLIENT_NAME_TAKEN', 409, 'caller'],
  ['TRASH_SUBTREE_CHANGED', 409, 'caller'],
  ['ACCESS_LAST_MANAGER', 409, 'caller'],
  ['CLIENT_REQUEST_REQUIRED', 422, 'caller'],
  ['PROVIDER_NOT_ASSESSED', 409, 'caller'],
  ['CLIENT_HANDLES_HEALTH', 409, 'caller'],
  ['CLIENT_NO_AGENT_EDITS', 403, 'caller'],
  ['AUTH_CROSS_SITE', 403, 'caller'],
  ['AUTH_SESSION_MISMATCH', 403, 'caller'],
  ['QUOTA_EXCEEDED', 429, 'caller'],
  ['DELEGATION_EXCLUDES_OPERATION', 403, 'caller'],
  ['DELEGATION_EXCLUDES_DECISION', 403, 'caller'],
  ['DELEGATION_EXCLUDES_INTAKE', 403, 'caller'],
  ['DELEGATION_NARROWED', 403, 'caller'],
  ['DELEGATION_OUT_OF_PURPOSE', 403, 'caller'],
  ['DELEGATION_NOT_LIVE', 401, 'caller'],
  ['AGENT_QUOTA_EXCEEDED', 429, 'caller'],
  ['DELEGATION_WIDENS', 403, 'caller'],
  ['DELEGATION_ALREADY_LIVE', 409, 'caller'],
  ['DELEGATION_EXPIRED', 403, 'caller'],
  ['DELEGATION_REVOKED', 403, 'caller'],
  ['LEASE_HELD', 409, 'caller'],
  ['LEASE_EXPIRED', 410, 'caller'],
  ['LEASE_NOT_OWNED', 403, 'caller'],
  ['TASK_NOT_PICKABLE', 409, 'caller'],
  ['AUDIENCE_NOT_PERMITTED', 422, 'caller'],
  ['MENTION_NOT_READABLE', 422, 'caller'],
  ['PRESET_FIELD_UNCLASSIFIED', 422, 'caller'],
  ['PRESET_TYPE_UNKNOWN', 404, 'caller'],
  ['PRESET_FIELD_UNPLACEABLE', 409, 'caller'],
  ['PRESET_FIELD_DUPLICATE', 422, 'caller'],
  ['PRESET_FIELD_INVALID', 422, 'caller'],
  ['GATE_PENDING', 409, 'caller'],
  ['GATE_ALREADY_DECIDED', 409, 'caller'],
  ['GATE_NOT_APPROVED', 409, 'caller'],
  ['PROPOSAL_SUPERSEDED', 409, 'caller'],
  ['PROPOSAL_SCOPE_EXCEEDED', 422, 'caller'],
  ['FOUR_EYES_REQUIRED', 409, 'caller'],
  ['BUDGET_UNAVAILABLE', 409, 'caller'],
  ['BUDGET_EXHAUSTED', 402, 'caller'],
  // #1623 R1: the worker's own stop, retained with its outcome (`run.end`).
  ['RUN_ENDED', 409, 'caller'],
  ['EVIDENCE_MISMATCH', 409, 'caller'],
  ['GATE_NOT_FOUND', 404, 'caller'],
  ['GATE_EXPIRED', 410, 'caller'],
  ['LINEAGE_TERMINAL', 409, 'caller'],
  ['CHANGE_ROUNDS_EXHAUSTED', 409, 'caller'],
  ['RESERVATION_NOT_CLAIMABLE', 409, 'caller'],
  ['REFERENCE_NOT_READY', 409, 'caller'],
  ['TYPE_MISMATCH', 422, 'caller'],
  ['UPLOADS_PAUSED', 409, 'caller'],
  ['LINEAGE_NOT_ON_TASK', 409, 'caller'],
  ['CAP_BINDING_MISMATCH', 409, 'caller'],
  ['ACTUAL_EXPENDITURE_UNSUPPORTED', 422, 'caller'],
  ['SUCCESSOR_OUT_OF_BOUNDS', 409, 'caller'],
  // AW-02, instruction files pinned by digest.
  ['ACTIVATION_MODE_NOT_PERMITTED', 403, 'caller'],
  ['DELEGATION_EXCLUDES_ACTIVATION', 403, 'caller'],
  ['DEFINITION_DIGEST_MISMATCH', 409, 'caller'],
  ['DEFINITION_UNAVAILABLE', 409, 'caller'],
  ['OCCURRENCE_UNKNOWN', 404, 'caller'],
  ['WORKER_REQUIRED', 403, 'caller'],
  ['APPROVAL_NOT_STANDING', 409, 'caller'],
  ['DEFINITION_REVOKED', 409, 'caller'],
  ['AUTHORITY_LOST', 409, 'caller'],
  ['DECISION_STALE', 409, 'caller'],
  ['EFFECT_NOT_RECONCILABLE', 409, 'caller'],
  ['EFFECT_NOT_DISPATCHED', 409, 'caller'],
  ['EFFECT_NOT_OBSERVED', 409, 'caller'],
  ['LIABILITY_NOT_UNKNOWN', 409, 'caller'],
  // AW-01, the broker's model call (AUTHORITY_LOST, DECISION_STALE and
  // EFFECT_NOT_RECONCILABLE are the core's, above).
  ['OPERATION_NOT_CATALOGUED', 403, 'caller'],
  ['LOCAL_MODEL_REQUIRED', 501, 'caller'],
  // C60, the client's model use.
  ['CLIENT_MODEL_USE_OFF', 403, 'caller'],
  // AW-01 S3, a bound field's row.
  ['SOURCE_UNREADABLE', 422, 'caller'],
  ['SUBSCRIPTION_UNATTENDED', 403, 'caller'],
  ['SUBSCRIPTION_OTHER_TENANT', 403, 'caller'],
  ['SUBSCRIPTION_NOT_OWN_WORK', 403, 'caller'],
  ['SUBSCRIPTION_NOT_FOR_CLIENT_WORK', 403, 'caller'],
  ['SUBSCRIPTION_NOT_OWNER_STARTED', 403, 'caller'],
  ['RATE_LIMITED', 409, 'caller'],
  ['COPY_NOT_REGISTERED', 409, 'caller'],
  // #1623 R3: the attempt's call limit and the model turn.
  ['CALL_LIMIT_REACHED', 409, 'caller'],
  ['TURN_MALFORMED', 422, 'caller'],
  ['TURN_ORDINAL_STALE', 409, 'caller'],
  ['PROVENANCE_UNBOUND', 422, 'caller'],
  ['LIABILITY_UNKNOWN', 409, 'caller'],
  // #1531: one call per message, and carried calls.
  ['STILL_ANSWERING', 409, 'caller'],
  ['ANSWER_ENDED', 409, 'caller'],
  ['CARRIAGE_UNAVAILABLE', 409, 'caller'],
  // #1508: the paid chat's held path.
  ['PROMPT_TOO_LARGE', 422, 'caller'],
  ['CUSTODY_NOT_ADMITTED', 409, 'caller'],
  // AW-08, the launch gate and its client sign-off.
  ['LAUNCH_NOT_DECIDED', 409, 'caller'],
  ['CLIENT_SIGNOFF_REQUIRED', 409, 'caller'],
  // Launch from the task.
  ['LAUNCH_NO_AGENT', 409, 'caller'],
  ['LAUNCH_CLIENT_TASK', 409, 'caller'],
  ['AGENT_NOT_ACTIVE', 409, 'caller'],
  ['RUN_ALREADY_OPEN', 409, 'caller'],
  // C80's rows, read after the table from `site/refusal-rows.ts`.
  ['CHANGE_ENVELOPE_EXCEEDED', 422, 'caller'],
  ['APPROVER_NOT_CONFIGURED', 409, 'caller'],
  ['APPROVER_NOT_CONFIGURED_ONE', 403, 'caller'],
  ['SELF_APPROVAL_REFUSED', 403, 'caller'],
  // R5's two, beside C80's.
  ['SINGLE_OPERATOR_REFUSED', 409, 'caller'],
  ['ASTRA_REVIEW_MISSING', 409, 'caller'],
  ['CORRECTION_PARTY_MISMATCH', 409, 'caller'],
  ['PAGE_OUTSIDE_PARTY_SITE', 409, 'caller'],
  ['REQUESTER_GRANT_ENDED', 409, 'caller'],
  ['CORRECTION_NOT_OWN_WORK', 409, 'caller'],
  ['VERSION_NOT_READY', 409, 'caller'],
  ['VERSION_UNVERIFIED', 409, 'caller'],
  // #2316: the party-site store's, as client.bind_site answers them.
  ['SITE_BOUND_ELSEWHERE', 409, 'caller'],
  ['PAGE_BOUND_ELSEWHERE', 409, 'caller'],
  ['SITE_UNDER_CORRECTION', 409, 'caller'],
  ['PAGE_UNDER_CORRECTION', 409, 'caller'],
  ['PAGE_OUTSIDE_HOLDER_SITE', 409, 'caller'],
  ['CAPTURE_ALREADY_ASKED', 409, 'caller'],
  ['CAPTURE_NOT_CLAIMABLE', 409, 'caller'],
  ['CAPTURE_NOT_CLAIMED', 409, 'caller'],
  ['PICTURE_TOO_LARGE', 422, 'caller'],
  ['CLIENT_REVIEW_OFF', 409, 'caller'],
  ['CHANGE_REQUEST_ALREADY_FILED', 409, 'caller'],
  ['CHANGE_REQUEST_ALREADY_DECIDED', 409, 'caller'],
  ['CARRY_NOT_READY', 409, 'caller'],
  ['REVIEW_ALREADY_DECIDED', 409, 'caller'],
  ['MEDIA_STORE_OFF', 501, 'caller'],
  ['CAMERA_ORIGINAL', 422, 'caller'],
  ['TYPE_UNSUPPORTED', 422, 'caller'],
  ['TOO_LARGE_FOR_CLASS', 422, 'caller'],
  ['UPLOAD_NOT_OPEN', 409, 'caller'],
  ['UPLOAD_INCOMPLETE', 409, 'caller'],
  ['UPLOAD_MISMATCH', 409, 'caller'],
  ['UPLOAD_UNVERIFIED', 409, 'caller'],
  ['UPLOAD_GONE', 409, 'caller'],
  ['STORE_REFUSED', 502, 'caller'],
  ['STORE_ANSWER_REFUSED', 502, 'caller'],
  ['POOL_REVIEW_ALREADY_RECORDED', 409, 'caller'],
  ['VOICE_NOT_SUBMITTED', 409, 'caller'],
  ['VOICE_ANSWERS_CHANGED', 409, 'caller'],
  // #2739: a voice pack made from older answers, a round not asked for, a round already there.
  ['VOICE_PACK_SOURCE_CHANGED', 409, 'caller'],
  ['VOICE_PACK_ROUND_NOT_OPEN', 409, 'caller'],
  ['VOICE_PACK_ROUND_TAKEN', 409, 'caller'],
  // #2740: a review of a round a later one has followed.
  ['VOICE_REVIEW_CLOSED', 409, 'caller'],
  // #4209: too few grades, a round asked for already, none left, and a finished pack.
  ['VOICE_REVIEW_INCOMPLETE', 409, 'caller'],
  ['VOICE_REVIEW_REQUESTED', 409, 'caller'],
  ['VOICE_REVIEW_NO_ROUNDS_LEFT', 409, 'caller'],
  ['VOICE_PACK_FINISHED', 409, 'caller'],
  // #4234: a page whose headings are wrong, one out of its client's folder, one that changes nothing.
  ['VOICE_PACK_PAGE_SHAPE', 409, 'caller'],
  ['VOICE_PACK_PAGE_MOVED', 409, 'caller'],
  ['VOICE_PACK_PAGE_UNCHANGED', 409, 'caller'],
  // #4210: a portrait of a pack still in review.
  ['VOICE_PACK_NOT_FINISHED', 409, 'caller'],
  ['REFERENCE_READ_UNAVAILABLE', 501, 'caller'],
  ['PARENT_TRASHED', 409, 'caller'],
  ['ALREADY_TRASHED', 409, 'caller'],
  ['TASK_NOT_DELETABLE', 409, 'caller'],
  ['DELETE_REQUEST_PENDING', 409, 'caller'],
  ['DELETE_REQUEST_NOT_PENDING', 409, 'caller'],
  ['CLIENT_HAS_OPEN_TASKS', 409, 'caller'],
  ['CLIENT_ALREADY_ARCHIVED', 409, 'caller'],
  ['CLIENT_NOT_ARCHIVED', 409, 'caller'],
  // #2642: an archived client's record reads and does not change.
  ['CLIENT_ARCHIVED', 409, 'caller'],
  // #2715: a brand voice answer not valid for its question, named in the refusal.
  ['VOICE_ANSWER_REFUSED', 422, 'caller'],
  // A brand voice submit with fewer answers than it needs, the count named in the fix.
  ['VOICE_NOT_READY', 409, 'caller'],
  // A brand voice upgrade naming a release that is not released, or one the answers cannot reach.
  ['VOICE_VERSION_UNKNOWN', 422, 'caller'],
  ['VOICE_UPGRADE_REFUSED', 409, 'caller'],
  // A voice app copy onto a client who already has brand voice answers here.
  ['VOICE_ALREADY_ANSWERED', 409, 'caller'],
  // A voice app copy onto a client an earlier copy already brought across.
  ['VOICE_ALREADY_COPIED', 409, 'caller'],
  ['CONTACT_NOT_OF_THIS_CLIENT', 404, 'caller'],
  // #2646: a service named on a client is one of this business's; a service name is taken once.
  ['SERVICE_NOT_FOUND', 404, 'caller'],
  ['SERVICE_NAME_TAKEN', 409, 'caller'],
  // A tag named on a client is one of this business's client tags.
  ['CLIENT_TAG_NOT_FOUND', 404, 'caller'],
  ['TAG_ARCHIVED', 409, 'caller'],
  ['TAG_NOT_ARCHIVED', 409, 'caller'],
  // #1999 D3: an address another business holds is not made a login here.
  ['LOGIN_HELD_ELSEWHERE', 409, 'caller'],
  // A client's login: one live login or invitation per client.
  ['CLIENT_LOGIN_TAKEN', 409, 'caller'],
];

/**
 * The runtime's own thirty-six, as `core-runtime` names them; T2c1 added
 * three, T2c2 one, T2g one, T3d1 one, AW-02 four, AW-01 J four, AW-08 two.
 */
const RUNTIME = [
  'ACTIVATION_MODE_NOT_PERMITTED',
  'ACTUAL_EXPENDITURE_UNSUPPORTED',
  'APPROVAL_NOT_STANDING',
  'AUTHORITY_LOST',
  'BUDGET_EXHAUSTED',
  'BUDGET_UNAVAILABLE',
  'CAP_BINDING_MISMATCH',
  'CHANGE_ROUNDS_EXHAUSTED',
  'CLIENT_SIGNOFF_REQUIRED',
  'DECISION_STALE',
  'DEFINITION_DIGEST_MISMATCH',
  'DEFINITION_REVOKED',
  'DEFINITION_UNAVAILABLE',
  'DELEGATION_EXCLUDES_ACTIVATION',
  'EFFECT_NOT_OBSERVED',
  'EFFECT_NOT_RECONCILABLE',
  'EVIDENCE_MISMATCH',
  'FOUR_EYES_REQUIRED',
  'GATE_ALREADY_DECIDED',
  'GATE_EXPIRED',
  'GATE_NOT_FOUND',
  'LAUNCH_NOT_DECIDED',
  'LEASE_EXPIRED',
  'LEASE_HELD',
  'LEASE_NOT_OWNED',
  'LIABILITY_NOT_UNKNOWN',
  'LINEAGE_NOT_ON_TASK',
  'LINEAGE_TERMINAL',
  'OCCURRENCE_UNKNOWN',
  'PROPOSAL_SCOPE_EXCEEDED',
  'PROPOSAL_SUPERSEDED',
  'RESERVATION_NOT_CLAIMABLE',
  'SCOPE_NOT_GRANTED',
  'SUCCESSOR_OUT_OF_BOUNDS',
  'TRANSITION_NOT_PERMITTED',
  'WORKER_REQUIRED',
];

describe('the refusal catalogue', () => {
  it('registers the same codes, in the same order, under the same status and visibility', () => {
    expect(
      REFUSAL_REGISTER.map((row) => [row.code, statusOf(row.code), row.visibility]),
    ).toStrictEqual(CATALOGUE);
  });

  it('names the same thirty-six as the runtime’s own, each under its register status', () => {
    expect(Object.keys(SUGGESTED_STATUS).toSorted()).toStrictEqual(RUNTIME);
    for (const [code, status] of Object.entries(SUGGESTED_STATUS)) {
      expect(status, code).toBe(CATALOGUE.find(([listed]) => listed === code)?.[1]);
    }
  });
});

/** What `apps/api/app.ts` puts on the wire for a command refusal. */
const wire = (refusal: CommandRefusal): readonly [number, string] => [
  statusOf(refusal.code),
  JSON.stringify({
    refused: true,
    code: refusal.code,
    names: refusal.names,
    fixes: refusal.fixes,
  }),
];

/** Every key of the shaped refusal, in order, so a stray or reordered key is seen. */
const keys = (refusal: CommandRefusal): string => JSON.stringify(refusal);

const untouched = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(`reached the database at .${String(property)}`);
    },
  },
) as unknown as TenantQuery;

describe('one refusal from each road, byte for byte', () => {
  it('a runtime refusal: reason then fix, into fixes', () => {
    const result = refuseRuntime('LEASE_EXPIRED', 'The lease ended.', 'Pick the work up again.');
    if (result.ok) throw new Error('unreachable');
    const shaped = result.refusal;
    expect(keys(shaped)).toBe(
      '{"refused":true,"code":"LEASE_EXPIRED","names":[],"fixes":["The lease ended.","Pick the work up again."]}',
    );
    expect(wire(shaped)).toStrictEqual([
      410,
      '{"refused":true,"code":"LEASE_EXPIRED","names":[],"fixes":["The lease ended.","Pick the work up again."]}',
    ]);
  });

  it('a delegation refusal the runtime passes through', () => {
    const shaped = refuseCommand(
      'DELEGATION_NOT_LIVE',
      [],
      ['The delegation is over.', 'Ask again.'],
    );
    expect(wire(shaped)).toStrictEqual([
      401,
      '{"refused":true,"code":"DELEGATION_NOT_LIVE","names":[],"fixes":["The delegation is over.","Ask again."]}',
    ]);
  });

  it('an authority refusal', () => {
    const shaped = refuseCommand(
      'SCOPE_NOT_GRANTED',
      [],
      ['No grant covers this.', 'Ask for one.'],
    );
    expect(keys(shaped)).toBe(
      '{"refused":true,"code":"SCOPE_NOT_GRANTED","names":[],"fixes":["No grant covers this.","Ask for one."]}',
    );
    expect(wire(shaped)[0]).toBe(403);
  });

  it('a records refusal keeps its names', () => {
    const shaped = refuseRecords('FIELD_UNKNOWN', ['colour'], ['Use a field it has.']);
    expect(wire(shaped)).toStrictEqual([
      422,
      '{"refused":true,"code":"FIELD_UNKNOWN","names":["colour"],"fixes":["Use a field it has."]}',
    ]);
  });
});

describe('one refusal from each road, byte for byte', () => {
  it('an identity refusal, person and agent, carries no names', () => {
    expect(wire(refuseCommand('ACTOR_INACTIVE', [], ['Ask an admin.']))).toStrictEqual([
      403,
      '{"refused":true,"code":"ACTOR_INACTIVE","names":[],"fixes":["Ask an admin."]}',
    ]);
    expect(wire(refuseCommand('AUTH_SESSION_EXPIRED', [], ['Sign in again.']))).toStrictEqual([
      401,
      '{"refused":true,"code":"AUTH_SESSION_EXPIRED","names":[],"fixes":["Sign in again."]}',
    ]);
  });

  it('an audit-only code leaves as the NOT_FOUND a fabricated identifier gets', () => {
    const hidden = asCallerVisible(refuseCommand('WRONG_BUSINESS', ['task'], ['other']));
    expect(wire(hidden)).toStrictEqual(wire(refuseNotFound()));
    expect(wire(hidden)).toStrictEqual([
      404,
      '{"refused":true,"code":"NOT_FOUND","names":[],"fixes":["Check the identifier against the one you were given.","If you believe it exists, ask someone who can already see it to share it with you."]}',
    ]);
  });

  it('a command refusal minted in a handler', async () => {
    const outcome = await handbackLease(
      untouched,
      {
        leaseId: '3f1d2f3a-0000-4000-8000-000000000001',
        fence: 1,
        outcome: 'completed',
        actualMinor: 0,
      },
      '3f1d2f3a-0000-4000-8000-0000000000a9',
    );
    if (!isRefused(outcome)) throw new Error('unreachable');
    expect(wire(outcome.refusal)[0]).toBe(422);
    expect(keys(outcome.refusal)).toMatch(
      /^\{"refused":true,"code":"ACTUAL_EXPENDITURE_UNSUPPORTED","names":\["actualMinor"\],"fixes":\[/u,
    );
  });
});

const ISSUER: string = TEST_ISSUER;
const ALPHA = '11111111-1111-4111-8111-111111111111';
const MIA = '22222222-2222-4222-8222-222222222222';

/** Answers the boundary's own admission insert with nothing; anything else throws. */
const stubDatabase = (): Database =>
  ({
    log: { record: () => {}, statements: () => [] },
    withBusiness: async (businessId: string, run: (tx: unknown) => Promise<unknown>) =>
      await run({
        businessId,
        query: (text: string) => {
          if (!text.trimStart().startsWith('insert into public.authentication_attempts')) {
            return Promise.reject(new Error('the stub database has no rows'));
          }
          return Promise.resolve([]);
        },
      }),
    close: () => Promise.resolve(),
  }) as unknown as Database;

const api = createApi({
  database: stubDatabase(),
  executeCommand,
  executeRead,
  verify: createSupabaseVerifier(testSignIn(ISSUER)),
  resolveBusiness: (key) => Promise.resolve(key === 'alpha' ? ALPHA : undefined),
});

async function raw(
  business: string,
  body: string,
  token?: string,
): Promise<readonly [number, string]> {
  const response = await api.fetch(
    new Request(`http://api.test/api/b/${business}/task/create`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body,
    }),
  );
  return [response.status, await response.text()];
}

const create = '{"operationId":"33333333-3333-4333-8333-333333333333","fields":{"title":"x"}}';

describe('the boundary’s own refusals, as the HTTP response carries them', () => {
  it('answers an unsigned request, a non-object body and an unknown business the same way', async () => {
    const token = await signBearer({
      sub: MIA,
      aud: 'authenticated',
      iss: ISSUER,
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 600,
      // The first sign-in, as GoTrue stamps it (C58's 12-hour limit is measured from it).
      amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }],
    });
    expect(await raw('alpha', create)).toStrictEqual([
      401,
      '{"refused":true,"code":"AUTH_UNKNOWN_LOGIN","names":[],"fixes":["Sign in. This endpoint reads the caller from verified authentication only."]}',
    ]);
    expect(await raw('alpha', '"not an object"', token)).toStrictEqual([
      400,
      '{"refused":true,"code":"COMMAND_BODY_INVALID","names":[],"fixes":["Send a JSON object holding the command’s own fields."]}',
    ]);
    expect(await raw('bravo', create, token)).toStrictEqual([
      403,
      '{"refused":true,"code":"AUTH_NO_MEMBERSHIP","names":[],"fixes":["ask an administrator of this business to link this login to a person","check that the business named in the request is the intended one"]}',
    ]);
  });
});
