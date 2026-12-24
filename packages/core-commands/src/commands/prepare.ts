// SPDX-License-Identifier: AGPL-3.0-only
//
// What every command needs before it can do anything: the installed task
// type, the caller's authority, the record the request named, and the
// revision that record is actually at.
//
// All four are here rather than in the commands for the same reason the
// envelope owns the audit event. A command that read its own target could
// read it with a different filter; a command that checked its own authority
// could check a different action; and the one that forgot would look exactly
// like the others until someone tried it.
//
// The order is deliberate. Authority comes before the read, so a caller with
// no grant learns nothing about whether the record exists. The read comes
// before the revision comparison, so a stale revision against a record that
// is not there is `NOT_FOUND` and not `VERSION_STALE` — the first answer tells
// the caller nothing they did not already present.
//
// The read of the target also *locks* it. A review found the revision check
// reading a row another transaction was already rewriting: two `task.update`
// calls presenting the same `expectedRevision` both passed the comparison —
// each against the committed row, neither seeing the other's uncommitted write
// — and both applied, so the second silently restored the first's old title
// and the caller who lost was told `applied`. Optimistic concurrency is only
// as good as the row the comparison reads, so the row is taken `for update`
// before it is compared: the second transaction waits, re-reads the revision
// the first committed, and is refused `VERSION_STALE` as the contract says.
// The lock is here, in the one read every targeted command shares, for the
// same reason the authority check is — a lock taken by each handler is a lock
// the next handler forgets.
//
// The authority *target* likewise comes from the declaration and not from the
// body. It was derived from `request.recordId` whenever the field was present,
// which meant an untargeted command inherited whatever record the caller named:
// a record-scoped write grant that is refused a plain `task.create` was allowed
// one by sending the `recordId` of the record it did hold. A command that
// targets no record is checked against the business, and a target field that
// its declaration has no use for is refused rather than ignored.

import {
  advisoryLock,
  checkAuthority,
  lockAccess,
  refuseStaleMoneyStep,
  subjectsOf,
  wayfinderFacts,
  isUuid,
} from '../../../core-records/src/index.ts';
import type {
  TenantQuery,
  Session,
  Scope,
  ScopeRequest,
  EntryPoint,
} from '../../../core-records/src/index.ts';
import { refuseCommand, refuseNotFound, type CommandRefusal } from './refusal.ts';
import { refused, type Refused } from './outcome.ts';
import { REVIEW_TARGET_LOOKUPS } from './review-lookups.ts';
import { MEDIA_TARGET_LOOKUPS } from './media-lookups.ts';
import { REFERENCE_TARGET_LOOKUPS, referenceScope } from './reference-lookups.ts';
import { CLIENT_FIRST_LOOKUPS, CLIENT_TARGET_LOOKUPS } from './client-lookups.ts';
import { revokesAsManager } from './credential-door.ts';
import { deploymentCarrier, readTaskSpine, type CommandContext, type TaskRow } from './context.ts';
import {
  admitsSelfWrite,
  declarationOf,
  WAYFINDER_MAP_LOCK,
  type CommandDeclaration,
} from '../../../core-wire/src/index.ts';
import type { CommandRequest, UncheckedRequest } from './requests.ts';
import { IDENTIFIER_FIELDS, parseRequest, refuseUndescribed } from './operands.ts';
import { refuseUnstorable, unstorableOperands } from './values.ts';

export const REVISION_FIXES: readonly string[] = [
  'Read the record and send the revision you are writing against as expected_revision.',
  'A write against a stale revision is refused, never merged.',
];
const EXTERNAL_FIXES: readonly string[] = [
  'A person without a membership may read what was shared with them and nothing more.',
  'Ask an administrator of this business for a membership to do this.',
];

/** The revision a targeted request named, or nothing. Absent on the untargeted ones. */
export function expectedRevisionOf(request: UncheckedRequest): number | undefined {
  return typeof request['expectedRevision'] === 'number' ? request['expectedRevision'] : undefined;
}
/**
 * The facts a caller may never state about their own request (D06).
 *
 * Every one of these is derived by the server: the business from the path and
 * the login mapping, the actor and the person from the resolved session, the
 * times from the server's clock, the revision from the record, and `source`
 * from the actor kind and the entry point. A body carrying one of them is a
 * body claiming a fact it is not in a position to know.
 *
 * **Why a typed refusal and not a quiet drop.** The accepted ledger (D06)
 * requires a typed refusal and unchanged domain state rather than dropping
 * them and doing the write anyway. The difference matters to the caller: a
 * client that believed it had set `actor_id` would get a `200` and no
 * correction, so the bug would live in the client and the server would look
 * fine. A refusal naming the keys is the only answer that
 * gets the field removed.
 *
 * **Why `FIELD_NOT_WRITABLE` and not `COMMAND_BODY_INVALID`.** The register
 * already spells this: "A payload carried a derived field", contract 4.3. The
 * body is well-formed JSON of well-formed keys, so calling it invalid would
 * send an author looking for a syntax mistake; what is wrong is that one of
 * its fields is the server's to write. `SOURCE_SPOOFED` stays what it is —
 * `tasks-write.ts` uses it for `source` *inside `fields`*, and for
 * `intake_state` there on create only (on update that is `TRANSITION_PROTECTED`
 * naming `task.triage`), where the mistake is claiming a provenance rather than
 * writing a derived value — and the two are told apart by where the key appears.
 *
 * The check is here, in the one place every command is prepared, rather than
 * in each handler. A rule held in one handler is a rule the next handler
 * forgets, and the four runtime commands added beside it inherit this one
 * without a line of their own.
 */
export const SYSTEM_OWNED_FIELDS: readonly string[] = [
  'actorId',
  'actor_id',
  'author',
  'authorActorId',
  'author_actor_id',
  'businessId',
  'business_id',
  'createdAt',
  'created_at',
  'entryPoint',
  'entry_point',
  'personId',
  'person_id',
  'postedAt',
  'posted_at',
  'revision',
  'source',
  'updatedAt',
  'updatedBy',
  'updatedByActorId',
  'updated_at',
  'updated_by_actor_id',
];
export const SYSTEM_OWNED_FIXES: readonly string[] = [
  'These fields are derived by the server and cannot be sent: remove them and send the request again.',
  'The business comes from the path, the actor and the person from your authenticated session, the times from the server clock, and the revision from the record.',
  'To write against a revision, send expected_revision. To be a different actor, sign in as one.',
];
/**
 * The installed field keys whose write mode is `system`, across every live
 * field of every record type in the business.
 *
 * Read from `field_defs` rather than written out, because the installed
 * metadata is what says a field is the server's to write: `completed_at` and
 * `key` on the task, the comment's `task` and `edited_at`, the state's
 * `machine_category`, and whatever a preset later installs as `system`.
 * `SYSTEM_OWNED_FIELDS` is the envelope's facts, which are no field's; this is
 * the fields', and a hand-copied list of them is the drift root ruling 1 rules
 * out.
 */
const INSTALLED_SYSTEM_FIELDS = `
  select distinct key from public.field_defs
   where business_id = $1 and write_mode = 'system' and deactivated_at is null`;

/**
 * The system keys a request carries *at its top level*: the envelope's own
 * and every installed system field's (root ruling 1).
 *
 * Only the top level. A key nested in an operand is that operand's business:
 * `fields.completed_at` is the field engine's refusal, `fields.source` stays
 * `SOURCE_SPOOFED`, and a plan's field definitions carry `key` by design. It
 * is not an unknown-key policy either: a key that is neither the envelope's
 * nor an installed system field is left to the operation, as before. An own
 * property only, so a field installed under a name `Object.prototype` also
 * has is not claimed by every body.
 *
 * Exported because the read half and the agent path need the same answer and a
 * second copy of the list is a second thing to forget: `reads/dispatch.ts`
 * and `agent-envelope.ts` apply this rule to their own payloads. The keys and
 * the values come back apart because they have different destinations: the
 * keys are named in the refusal, the values go only to the audit row (T1-N4),
 * and a helper that returned them together would invite a caller to put both
 * in the response.
 */
export async function claimedSystemFields(
  tx: TenantQuery,
  payload: unknown,
): Promise<
  | { readonly keys: readonly string[]; readonly values: Readonly<Record<string, unknown>> }
  | undefined
> {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const named = payload as Readonly<Record<string, unknown>>;
  const installed = await tx.query<{ readonly key: string }>(INSTALLED_SYSTEM_FIELDS, [
    tx.businessId,
  ]);
  const owned = new Set([...SYSTEM_OWNED_FIELDS, ...installed.map((row) => row.key)]);
  const keys = [...owned].filter((field) => Object.hasOwn(named, field)).toSorted();
  if (keys.length === 0) return undefined;
  return { keys, values: Object.fromEntries(keys.map((field) => [field, named[field]])) };
}

/**
 * A request naming a fact the server owns, refused before anything is read.
 *
 * It is first, before the identifier shape and before authority, for the same
 * reason the identifier check is early: nothing about the business has been
 * read yet, so a caller learns only that the field they sent is not theirs to
 * send — which is exactly what they need to know and nothing else. The
 * attempted values go to the audit event and never to the response (T1-N4).
 * The one statement it runs reads the business's own field metadata and
 * nothing about any record.
 */
async function refuseSystemOwnedFields(
  tx: TenantQuery,
  request: UncheckedRequest,
): Promise<Refused | undefined> {
  const claimed = await claimedSystemFields(tx, request);
  if (claimed === undefined) return undefined;
  return refused(
    refuseCommand('FIELD_NOT_WRITABLE', claimed.keys, SYSTEM_OWNED_FIXES),
    claimed.values,
  );
}

/**
 * `NOT_FOUND`, and not a code that says "malformed".
 *
 * An identifier that cannot exist and an identifier that does not exist are
 * the same answer, and giving them different ones would tell a caller which
 * of their guesses were well formed.
 */
function refuseMalformedIdentifier(
  request: UncheckedRequest,
  declaration: CommandDeclaration,
): Refused | undefined {
  const named = request;
  const malformed = shapedHere(declaration).filter((field) => {
    const value = named[field];
    return typeof value === 'string' && !isUuid(value);
  });
  if (malformed.length === 0) return undefined;
  return refused(refuseNotFound());
}

/**
 * The operands a command writes to a text or jsonb column as the caller sent
 * them: a comment's body, a cancel's reason, a decision's note, a proposal's
 * purpose, currency, payload and step, a handback's report and successor, a
 * privacy incident's words (C55), a legal document version's words (C81), and
 * Astra's saved review of a page revision (#2076).
 *
 * Without this check, each of them could reach its insert holding a NUL or an
 * unpaired surrogate, which the column refuses with a raise. The owed refusal
 * would be a 503, the audit would read `failed`, and a retry of the same body
 * could never succeed. The rule is `values.ts`'s; this is the one place the
 * person path applies it. Add an operand's name here to cover it.
 *
 * `fields` is not listed. The field engine refuses a field value with the
 * field's own name and type (`values.ts`, `refuseWrongValueType`), and a
 * field key it does not know is `FIELD_UNKNOWN`, as before.
 */
const FREE_OPERANDS: readonly string[] = [
  'addFog',
  'addOutOfScope',
  'affected',
  'body',
  'contract',
  'currency',
  'dataClass',
  'deletion',
  'destination',
  'disclosures',
  'foundBy',
  'name',
  'note',
  'notes',
  'payload',
  'purpose',
  'reason',
  'receives',
  'report',
  'requestLink',
  'requestedBy',
  'retention',
  'review',
  'service',
  'step',
  'successor',
  'trainsOnIt',
  'value',
  'whatHappened',
  'where',
];

// Refuse unstorable operands by name after authorisation and before reading the target,
// so the handler cannot reach an insert that would raise on them.
function refuseUnstorableOperands(request: UncheckedRequest): Refused | undefined {
  // Questionnaire stores check every answer part and refuse it naming the question.
  const { command } = request;
  const unstorable = unstorableOperands(
    request,
    FREE_OPERANDS.filter((name) => command !== 'questionnaire.answer' || name !== 'value'),
  );
  if (unstorable.length === 0) return undefined;
  return refused(refuseUnstorable(unstorable));
}

const BODY_FIXES: readonly string[] = [
  'Send only the fields this command declares.',
  'A command that targets no existing record takes no record identifier.',
];

/**
 * The identifier fields a body carries that its operation does not take.
 *
 * Exported for the read half, which asks the same question of its own
 * operations (`reads/dispatch.ts`, root ruling 3) over `READ_IDENTIFIER_FIELDS`,
 * which holds this list and the identifiers only reads take, so a field added
 * here is refused on both paths or neither.
 * `null` is a value the caller sent, so it counts as present.
 */
export function irrelevantIdentifiers(
  named: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  fields: readonly string[] = IDENTIFIER_FIELDS,
): readonly string[] {
  return fields.filter((field) => named[field] !== undefined && !allowed.includes(field));
}

/**
 * A target field on a command that has no target.
 *
 * Refused and not ignored. Ignoring it is what let the field reach the
 * authority check while reaching nothing else, and a body whose identifier
 * the server quietly drops is a body the caller believes was honoured.
 */
function refuseIrrelevantTarget(
  request: UncheckedRequest,
  declaration: CommandDeclaration,
): Refused | undefined {
  // `untargetedIdentifiers` is absent exactly on a targeted row (`surface.ts`).
  const allowed = declaration.untargetedIdentifiers;
  if (allowed === undefined) return undefined;
  const irrelevant = irrelevantIdentifiers(request, allowed);
  if (irrelevant.length === 0) return undefined;
  return refused(refuseCommand('COMMAND_BODY_INVALID', irrelevant, BODY_FIXES));
}

/**
 * The task a lease belongs to, or nothing. Read-only and unlocked, like every
 * discovery read: the runtime takes the lease under its own locks later.
 */
export async function taskOfLease(tx: TenantQuery, leaseId: string): Promise<string | undefined> {
  const rows = await tx.query<{ readonly task_id: string }>(
    `select task_id from public.leases where business_id = $1 and id = $2`,
    [tx.businessId, leaseId],
  );
  return rows[0]?.task_id;
}

/** One way to find a scope: the body field that names the row, and how to read it. */
type ScopeLookup = readonly [
  field: string,
  find: (tx: TenantQuery, id: string) => Promise<Scope | undefined>,
];

/**
 * The scope the first well-formed identifier the body names resolves to, or
 * the business when none does. Asking at business scope means a body naming
 * no such row, foreign or fabricated, gets one answer, and a caller holding
 * nothing is refused `SCOPE_NOT_GRANTED` rather than told about the shape of
 * its body.
 */
async function firstScope(
  tx: TenantQuery,
  request: UncheckedRequest,
  lookups: readonly ScopeLookup[],
): Promise<Scope> {
  const named = request;
  for (const [field, find] of lookups) {
    const id = named[field];
    if (!isUuid(id)) continue;
    // eslint-disable-next-line no-await-in-loop -- the claim lookups: at most one of the two is named
    const scope = await find(tx, id);
    if (scope !== undefined) return scope;
  }
  return { kind: 'business', id: null };
}

async function firstRow(tx: TenantQuery, sql: string, id: string): Promise<Scope | undefined> {
  const rows = await tx.query<Scope>(sql, [tx.businessId, id]);
  return rows[0];
}

const BUSINESS: Scope = { kind: 'business', id: null };

/**
 * A grant at the scope it was issued on, a delegation at its purpose scope,
 * each read only for the command that revokes it, and a gate's task for the
 * decision on it.
 *
 * Each command reads its own field, and the other's is refused
 * (`refuseOtherTarget`). One list trying both fields for either command would
 * ask a `delegation.revoke` that also carried a `grantId` at that grant's
 * scope, and a record-scoped manager could tell a same-business delegation
 * outside their scope from a fabricated one by the answer.
 */
/** The task a gate's run belongs to, at record scope. */
const GATE_TASK: ScopeLookup = [
  'gateId',
  async (tx, id) => {
    const rows = await tx.query<{ readonly id: string }>(
      `select run.task_id as id
         from public.gates g
         join public.planned_runs run on run.business_id = g.business_id and run.id = g.run_id
        where g.business_id = $1 and g.id = $2`,
      [tx.businessId, id],
    );
    return rows[0] === undefined ? undefined : { kind: 'record', id: rows[0].id };
  },
];

/**
 * The party of the correction a decision or a revert ask names, read in this business only; one
 * on the business's own site has none and is asked of the business (R6).
 */
const CORRECTION_PARTY: ScopeLookup = [
  'correctionId',
  (tx, id) =>
    firstRow(
      tx,
      `select case when party_id is null then 'business' else 'party' end as kind, party_id as id
         from public.live_corrections
        where business_id = $1 and id = $2`,
      id,
    ),
];

const TARGET_LOOKUPS: Readonly<Record<string, ScopeLookup>> = {
  // C80: a request is asked at its task's client (#1693: the request names no
  // party), or the business for a task with no client (R6); an approval's is
  // the party of the correction it names, read in this business only, so a
  // correction elsewhere falls back to the business like any unknown target.
  'live_correction.request': [
    'taskId',
    (tx, id) =>
      firstRow(
        tx,
        `select case when r.uuid_7 is null then 'business' else 'party' end as kind, r.uuid_7 as id
           from public.records r
           join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
          where r.business_id = $1 and r.id = $2 and t.key = 'task' and r.deleted_at is null`,
        id,
      ),
  ],
  'live_correction.decide': CORRECTION_PARTY,
  'live_correction.revert': CORRECTION_PARTY,
  'live_correction.record_review': CORRECTION_PARTY,
  ...REVIEW_TARGET_LOOKUPS,
  ...MEDIA_TARGET_LOOKUPS,
  'grant.revoke': [
    'grantId',
    (tx, id) =>
      firstRow(
        tx,
        'select scope_kind as kind, scope_id as id from public.grants where business_id = $1 and id = $2',
        id,
      ),
  ],
  // T3a: a decision is asked on the task
  // its gate belongs to, so a person holding decide on exactly that task
  // reaches the runtime, which asks it again under its locks and, once the
  // gate is escalated, asks business scope. A gate that resolves to nothing
  // is asked at business scope, so a foreign and a fabricated id answer alike.
  'task.decide': GATE_TASK,
  // AW-04: the plan accept is that decision, asked the same way.
  'task.accept_plan': GATE_TASK,
  // MP-4-8: a duplicate is asked of the client it creates for, at party
  // scope; a body naming no client is asked of the business.
  'task.duplicate': [
    'client',
    (_tx, id) => Promise.resolve({ kind: 'party', id: id.toLowerCase() }),
  ],
  // C41-A: a step result is asked at its task's client while that is the onboarding's client, else the business.
  'onboarding.step_result': [
    'recordId',
    (tx, id) =>
      firstRow(
        tx,
        `select 'party' as kind, r.uuid_7 as id
           from public.onboarding_steps s
           join public.onboardings o on o.business_id = s.business_id and o.id = s.onboarding_id
           join public.records r on r.business_id = s.business_id and r.id = s.task_id
          where s.business_id = $1 and s.task_id = $2 and r.uuid_7 = o.client_id`,
        id,
      ),
  ],
  ...CLIENT_TARGET_LOOKUPS,
  ...REFERENCE_TARGET_LOOKUPS,
  'delegation.revoke': [
    'delegationId',
    (tx, id) =>
      firstRow(
        tx,
        'select purpose_scope_kind as kind, purpose_scope_id as id from public.delegations where business_id = $1 and id = $2',
        id,
      ),
  ],
};

/**
 * The target field of another revoke, on a `target` command. Refused and not
 * ignored, for the reason `refuseIrrelevantTarget` gives: a field the server
 * drops is a field the caller believes was honoured. A field the command
 * names as one of its own identifiers is its own, not another's: the task
 * `task.duplicate` copies is its `recordId`, which a step result's target is.
 */
function refuseOtherTarget(
  request: UncheckedRequest,
  declaration: CommandDeclaration,
): Refused | undefined {
  if (declaration.authorisedOn !== 'target') return undefined;
  const named = request;
  const own = TARGET_LOOKUPS[declaration.name]?.[0];
  const other = Object.values(TARGET_LOOKUPS)
    .map(([field]) => field)
    .filter((field) => field !== own && named[field] !== undefined)
    .filter((field) => !(declaration.untargetedIdentifiers ?? []).includes(field));
  if (other.length === 0) return undefined;
  return refused(refuseCommand('COMMAND_BODY_INVALID', other, BODY_FIXES));
}

/** The task a reservation's run or a lease belongs to, at record scope. */
const CLAIM_LOOKUPS: readonly ScopeLookup[] = [
  [
    'reservationId',
    async (tx, id) => {
      const rows = await tx.query<{ readonly id: string }>(
        `select run.task_id as id
           from public.reservations res
           join public.planned_runs run on run.business_id = res.business_id and run.id = res.run_id
          where res.business_id = $1 and res.id = $2`,
        [tx.businessId, id],
      );
      return rows[0] === undefined ? undefined : { kind: 'record', id: rows[0].id };
    },
  ],
  [
    'leaseId',
    async (tx, id) => {
      const task = await taskOfLease(tx, id);
      return task === undefined ? undefined : { kind: 'record', id: task };
    },
  ],
];

/**
 * What the authority check is asked about, by the declaration's
 * `authorisedOn` (see `CommandDeclaration`).
 *
 * - `record`: the task the body names in `recordId`, or the business when it
 *   names none.
 * - `business`: the business, whatever identifiers the body carries.
 * - `target`: the revoked row's own scope, or for `task.decide` the task
 *   its gate is on (the runtime asks decide again). A grant is asked about at the
 *   scope it was issued on and a delegation at its purpose scope, so a manager
 *   whose `manage` covers exactly that scope reaches the handler, which then
 *   asks the full ceiling (`authority-controls.ts`). An onboarding step's
 *   result is asked at its task's client.
 * - `claim`: the task the body's reservation or lease belongs to, asked at
 *   record scope as the runtime asks it under its locks.
 */
const SCOPE_OF: Readonly<
  Record<
    Exclude<CommandDeclaration['authorisedOn'], 'self'>,
    (tx: TenantQuery, request: UncheckedRequest, declaration: CommandDeclaration) => Promise<Scope>
  >
> = {
  record: (_tx, request) =>
    Promise.resolve(
      typeof request['recordId'] === 'string'
        ? { kind: 'record', id: request['recordId'] }
        : BUSINESS,
    ),
  business: () => Promise.resolve(BUSINESS),
  target: (tx, request, declaration) => {
    const first: ScopeLookup | undefined = CLIENT_FIRST_LOOKUPS[declaration.name];
    const own = TARGET_LOOKUPS[declaration.name];
    return firstScope(
      tx,
      request,
      [first, own].filter((each) => each !== undefined),
    );
  },
  claim: (tx, request) => firstScope(tx, request, CLAIM_LOOKUPS),
};

/**
 * The grant asked at its own scope and, refused there, at the covering map's
 * (W12): the first refusal stands when that fails too. `viaMap` is the map
 * whose grant admitted it, with the refusal that stands if the target leaves it.
 */
async function askCovered(
  tx: TenantQuery,
  session: Session,
  request: UncheckedRequest,
  declaration: CommandDeclaration,
  asked: ScopeRequest,
): Promise<Refused | { readonly viaMap?: { readonly id: string; readonly refusal: Refused } }> {
  const authorised = await checkAuthority(tx, subjectsOf(session), asked);
  if (authorised.ok) return {};
  if (await decidesAcrossTheClient(tx, session, declaration, asked)) return {};
  if (await revokesAsManager(tx, session, declaration)) return {};
  const map = await coveringMap(tx, request, declaration);
  const onMap: ScopeRequest = { ...asked, scope: { kind: 'record', id: map ?? null } };
  const again =
    map === undefined ? authorised : await checkAuthority(tx, subjectsOf(session), onMap, 'exact');
  if (map === undefined || !again.ok) return refused(authorised.refusal);
  return { viaMap: { id: map, refusal: refused(authorised.refusal) } };
}

/** The two answers to a budget stop, a person's alone (#796). */
const PARTY_ANSWERED: ReadonlySet<string> = new Set(['run.top_up', 'run.end_at_budget_stop']);

/**
 * A budget answer refused on its task, asked again across the task's client:
 * the party grant Access issues per client answers that client's stops. The
 * client is read with no trash filter, so each command keeps its own trash
 * rule (`run-answers.ts`). The runtime judges again under the run's locks.
 */
async function decidesAcrossTheClient(
  tx: TenantQuery,
  session: Session,
  declaration: CommandDeclaration,
  asked: ScopeRequest,
): Promise<boolean> {
  if (!PARTY_ANSWERED.has(declaration.name) || asked.scope.kind !== 'record') return false;
  const taskId = asked.scope.id;
  if (taskId === null || !isUuid(taskId)) return false;
  const [task] = await tx.query<{ readonly client: string | null }>(
    'select uuid_7 as client from public.records where business_id = $1 and id = $2::uuid',
    [tx.businessId, taskId],
  );
  if (task === undefined || task.client === null) return false;
  const across = { ...asked, scope: { kind: 'party' as const, id: task.client } };
  return (await checkAuthority(tx, subjectsOf(session), across)).ok;
}

/**
 * A command on this task asks its write grant again under the locks its
 * handler has taken since `prepareCommand` asked (#443): the refusal, or nothing.
 */
export async function askedAgain(
  tx: TenantQuery,
  context: CommandContext,
  recordId: string,
): Promise<Refused | undefined> {
  const { declaration } = context;
  const request = { command: declaration.name, recordId };
  const still = await askCovered(tx, context.session, request, declaration, {
    collection: declaration.collection,
    action: declaration.action,
    scope: { kind: 'record', id: recordId },
  });
  return 'refusal' in still ? still : undefined;
}

/**
 * A write whose store checks the task is live under a `for share` hold of its
 * row (tags, time) holds that row first, then asks its grant again where
 * `prepareCommand` asked it, the task or the business: a grant that ran out,
 * or was revoked, while this waited for the row refuses the write (#443).
 */
export async function heldThenAskedAgain(
  tx: TenantQuery,
  context: CommandContext,
  taskId: string,
): Promise<Refused | undefined> {
  // Never cast what is not an identifier: the store answers it as no task.
  if (!isUuid(taskId)) return undefined;
  await tx.query(
    `select 1 from public.records where business_id = $1 and id = $2::uuid for share`,
    [tx.businessId, taskId],
  );
  const { declaration } = context;
  if (declaration.authorisedOn === 'record') return await askedAgain(tx, context, taskId);
  const still = await checkAuthority(tx, subjectsOf(context.session), {
    collection: declaration.collection,
    action: declaration.action,
    scope: BUSINESS,
  });
  return still.ok ? undefined : refused(still.refusal);
}

/**
 * The map whose record-scoped grant also covers this request: the map a
 * targeted ticket belongs to, or the map a new task is filed under. Only a
 * task collection command, and never the record itself (its own scope was
 * the first question). `hold` reads the named task `for share`, so no retype
 * or move of it commits before the command does.
 */
async function coveringMap(
  tx: TenantQuery,
  request: UncheckedRequest,
  declaration: CommandDeclaration,
  hold = false,
): Promise<string | undefined> {
  if (declaration.collection !== 'task') return undefined;
  const named =
    declaration.authorisedOn === 'record'
      ? request['recordId']
      : declaration.name === 'task.create'
        ? request['parentId']
        : undefined;
  if (!isUuid(named)) return undefined;
  const id = named.toLowerCase();
  const facts = await wayfinderFacts(tx, id, hold);
  if (facts?.mapId === null || facts?.mapId === undefined) return undefined;
  // A create is covered only when filed under the map itself, never under a ticket.
  if (declaration.name === 'task.create') return facts.type === 'map' ? facts.mapId : undefined;
  return facts.mapId === id ? undefined : facts.mapId;
}

/** OWNER-3 A: writes judged under revocations' access lock; exclusive where the handler takes it. */
const ACCESS_LOCKERS =
  /^(?:access\.(?:grant|grant_preset|revoke|end|reset_factor)|grant\.revoke|credential\.issue|client_login\.revoke)$/u;

/**
 * The access lockers whose own act may change the caller's grant, so the door's ask is not
 * repeated at commit. `client_login.revoke` changes only the client's login, never its caller's
 * key, so its `access:share` at the client is asked again after its last wait like any write's.
 */
const JUDGED_BY_HANDLER =
  /^(?:access\.(?:grant|grant_preset|revoke|end|reset_factor)|grant\.revoke)$/u;

/**
 * The door's grant and money step-up asked once more after the command's last
 * wait, the audit chain's included (#444, #1011): the grant at the scope the
 * door asked it, map and all, judged at this statement's instant. A grant that
 * expired, or a step-up that went stale, while the command waited refuses it.
 * A revocation cannot commit in that wait (the access lock is held), but time
 * passes. A write whose own act may change its caller's grant (`JUDGED_BY_HANDLER`) is judged
 * by its handler under the exclusive access lock, so only its step-up is asked again.
 */
export async function askedAtCommit(
  tx: TenantQuery,
  session: Session,
  request: UncheckedRequest,
  declaration: CommandDeclaration,
  asked: ScopeRequest | undefined,
  /** A replay (#2307) applied no act, so a write on authority is asked its grant too. */
  replaying = false,
): Promise<CommandRefusal | undefined> {
  if (asked !== undefined && (replaying || !JUDGED_BY_HANDLER.test(declaration.name))) {
    const still = await askCovered(tx, session, request, declaration, asked);
    if ('refusal' in still) return still.refusal;
  }
  return await refuseStaleMoneyStep(tx, session, declaration, request);
}

/** Everything the handler needs first, or the refusal that stops it. */
export async function prepareCommand(
  tx: TenantQuery,
  session: Session,
  entryPoint: EntryPoint,
  request: UncheckedRequest,
  declaration: CommandDeclaration,
): Promise<
  | (CommandContext & {
      readonly request: CommandRequest;
      /** What the door asked, asked again once the command has done its work (`askedAtCommit`). */
      readonly asked: ScopeRequest | undefined;
    })
  | Refused
> {
  const spoofed = await refuseSystemOwnedFields(tx, request);
  if (spoofed !== undefined) return spoofed;
  const malformed = refuseMalformedIdentifier(request, declaration);
  if (malformed !== undefined) return malformed;

  const irrelevant =
    refuseIrrelevantTarget(request, declaration) ?? refuseOtherTarget(request, declaration);
  if (irrelevant !== undefined) return irrelevant;

  const spine = await readTaskSpine(tx);

  // The scope comes from the declaration's `authorisedOn`, not from whether
  // the command revises its target: a command naming a task is checked
  // against that task, a business command against the business, whatever
  // identifiers its body happens to carry, and a `target` command is left to
  // its handler, which asks the resolved row's own ceiling.
  const recordId = typeof request['recordId'] === 'string' ? request['recordId'] : undefined;
  // R4 before any grant row. A session with no membership stands on a read
  // share, and whatever else a row may say it holds, it writes only what
  // core-wire's `EXTERNAL_WRITES` lists (minimum contract 8.1 R4; a comment's
  // audience is `tasks-comment.ts`'s to narrow).
  if (!admitsSelfWrite(session.roleKey !== null, declaration.name)) {
    return refused(refuseCommand('SCOPE_NOT_GRANTED', [], EXTERNAL_FIXES));
  }
  // The map whose grant admitted this, and the refusal that stands if the
  // target has left it by the time it is locked.
  let viaMap: { readonly id: string; readonly refusal: Refused } | undefined;
  let asked: ScopeRequest | undefined;
  // A `self` row asks no grant: its handler reaches the caller's own rows only.
  if (declaration.authorisedOn !== 'self') {
    await lockAccess(tx, ACCESS_LOCKERS.test(declaration.name) ? undefined : 'shared');
    asked = {
      // From the declaration, never written in here: see `CommandDeclaration`.
      collection: declaration.collection,
      action: declaration.action,
      scope:
        (await referenceScope(tx, session, request)) ??
        (await SCOPE_OF[declaration.authorisedOn](tx, request, declaration)),
    };
    const authorised = await askCovered(tx, session, request, declaration, asked);
    if ('refusal' in authorised) return authorised;
    viaMap = authorised.viaMap;
  }
  // The one step-up (C59), inside the grant check and straight after it: only
  // a key in the money set, and the switch when switching it off, is asked, so
  // a caller without the grant is told that first, and nothing after this line
  // runs on a stale sign-in.
  const stale = await refuseStaleMoneyStep(tx, session, declaration, request);
  if (stale !== undefined) return refused(stale);
  // A field the row does not describe, after authority as on the agent prefix:
  // a caller without the right is told that first (R4, `external-party`).
  // Against the row itself: a replay prepares with the target left out, and
  // the revision the first call sent is still a field this row takes.
  const undescribed = refuseUndescribed(request, declarationOf(declaration.name));
  if (undescribed !== undefined) return refused(undescribed);
  // The body against its row's operands, once, after authority so a caller
  // holding nothing is told `SCOPE_NOT_GRANTED` and nothing about its body:
  // the typed request the command is handed, or the refusal naming what did
  // not match, which a missing target answers first when it is not an
  // identifier's.
  const parsed = parseRequest(request, declaration);
  if ('refusal' in parsed && !parsed.afterTarget) return refused(parsed.refusal);
  const unstorable = refuseUnstorableOperands(request);
  if (unstorable !== undefined) return unstorable;

  let target: TaskRow | undefined;
  if (declaration.targetsExistingRecord) {
    // Before any task row: a command that rewrites a subtree's links takes its
    // per-business lock first, so it never holds a row while waiting for it.
    // Only here, where the target is read: a replay re-judges authority with
    // `targetsExistingRecord` off, and it locks no record (`withheldNow`).
    if (declaration.serialise !== undefined) await serialiseOn(tx, declaration.serialise);
    if (declaration.serialise === WAYFINDER_MAP_LOCK) await holdMapOf(tx, recordId);
    // A target the runtime locks in its own order is only read here. The
    // read takes nothing, and the handler compares the revision under the
    // runtime's locks; locking it here would be a task lock held before the
    // cap and envelope the runtime then asks for.
    target = await lockTask(tx, spine.taskTypeId, recordId ?? '', {
      forUpdate: declaration.targetLock === 'command',
      keepKeys: declaration.serialise === WAYFINDER_MAP_LOCK || KEY_SHARED.has(declaration.name),
    });
    if (target === undefined) {
      // Not there, or there in another business: one answer, deliberately.
      return refused(refuseNotFound());
    }
    // Admitted by its map's grant: read the target's map again now it is held,
    // so a move that committed while this waited for the lock is refused. A
    // runtime-locked target is asked again at record scope under those locks.
    if (viaMap !== undefined && (await coveringMap(tx, request, declaration)) !== viaMap.id) {
      return viaMap.refusal;
    }
    // The grant was asked before the wait for the row: asked again, map and
    // all, now it is held, so a revocation that committed meanwhile refuses
    // the write (#443).
    if (asked !== undefined && declaration.targetLock === 'command') {
      const still = await askCovered(tx, session, request, declaration, asked);
      if ('refusal' in still) return still;
    }
    // A comment on a trashed task, or a launch of one (#3794), is answered as one
    // on a missing task, before the revision: the trash bumped it, and naming the
    // current revision would tell the caller the task is there (OWNER-CARD section
    // 6). The comment's handler keeps its own check for the agent path.
    if (['task.comment', 'task.launch'].includes(declaration.name) && target.deleted_at !== null) {
      return refused(refuseNotFound());
    }
    if (declaration.targetLock === 'command' && expectedRevisionOf(request) !== target.revision) {
      return refused(
        refuseCommand('VERSION_STALE', [`revision=${target.revision}`], REVISION_FIXES),
      );
    }
  } else if (
    viaMap !== undefined &&
    declaration.name === 'task.create' &&
    (await coveringMap(tx, request, declaration, true)) !== viaMap.id
  ) {
    // A create admitted by its parent map's grant: the parent is held and read
    // again, so a retype that committed while this waited is refused, and none
    // commits before the task is filed under it (the handler holds it `for share` too).
    return viaMap.refusal;
  }

  if ('refusal' in parsed) return refused(parsed.refusal);
  const carrier = deploymentCarrier();
  return {
    session,
    declaration,
    entryPoint,
    spine,
    target,
    carrier,
    request: parsed.request,
    asked,
  };
}

/**
 * The tenant half of `lockTask`'s filter.
 *
 * A constant, and the anchor I14's mutation proof edits. That proof copies
 * this package's source to a disposable directory, replaces this one line in
 * the copy with a condition that binds the same parameter and filters
 * nothing, and runs the copy's own `lockTask` and command path against a real
 * database (`tests/support/source-mutant.ts`, `tests/tenancy/production-lookup.test.ts`).
 * So the statement below is the one under test, and the shipped module has no
 * way to change its tenant filter at run time.
 */
const TENANT_PREDICATE = 'business_id = $1';

/** The per-business lock a declaration's `serialise` names, to the end of the transaction. */
export async function serialiseOn(tx: TenantQuery, key: string): Promise<void> {
  await advisoryLock(tx, `${key}:${tx.businessId}`);
}

/**
 * Wayfinder writes, these and the map-serialised ones, hold their target `for
 * no key update`, the lock their own update takes. A sibling ticket's frontier
 * refresh holds its map's summary lock while it key-shares this ticket, so a
 * `for update` here would wait it out while this command's own refresh waits
 * on that summary lock: two writes on one map's tickets would deadlock.
 */
const KEY_SHARED: ReadonlySet<string> = new Set(['task.claim', 'task.resolve']);

/**
 * A ticket's map row, held before the ticket: the order an update of the map
 * takes them in, since its summary refresh then reads the map's tickets. The
 * other way round, a close out of scope and an edit of its map deadlock.
 * `no key update`, as the map's own update takes it, so a ticket filed under
 * the map meanwhile does not wait.
 */
async function holdMapOf(tx: TenantQuery, recordId: string | undefined): Promise<void> {
  if (!isUuid(recordId)) return;
  const map = (await wayfinderFacts(tx, recordId.toLowerCase()))?.mapId;
  if (map === null || map === undefined || map === recordId.toLowerCase()) return;
  await tx.query(`select 1 from records where business_id = $1 and id = $2 for no key update`, [
    tx.businessId,
    map,
  ]);
}

/**
 * The target, held for the rest of the transaction.
 *
 * `for update` is the whole of the lost-update fix. A second caller presenting
 * the same `expectedRevision` blocks here until the first transaction ends,
 * and then — read committed being this server's default — re-reads the row as
 * the first committed it, revision and all. So the comparison in
 * `prepareCommand` runs against the revision the record is actually at rather
 * than the one it was at when the second caller started, and the loser is
 * refused instead of overwriting the winner.
 *
 * A row the first transaction deleted no longer matches, the read returns
 * nothing, and the second caller gets `NOT_FOUND` — which is the same answer
 * it would have got a moment later anyway.
 */
export async function lockTask(
  tx: TenantQuery,
  taskTypeId: string,
  recordId: string,
  options: { readonly forUpdate?: boolean; readonly keepKeys?: boolean } = {},
): Promise<TaskRow | undefined> {
  if (!isUuid(recordId)) return undefined;
  // `revision` is `bigint`, and this driver hands a bigint back as a string.
  // It is read as text and converted once, here, so no command has to know
  // that and none of them compares a number against a string.
  const rows = await tx.query<Omit<TaskRow, 'revision'> & { readonly revision: string }>(
    `select id, revision::text as revision, data, deleted_at, trash_batch_id
       from records
      where ${TENANT_PREDICATE} and record_type_id = $2 and id = $3
        ${options.forUpdate === false ? '' : options.keepKeys === true ? 'for no key update' : 'for update'}`,
    [tx.businessId, taskTypeId, recordId],
  );
  const row = rows[0];
  return row === undefined ? undefined : { ...row, revision: Number(row.revision) };
}

/**
 * The identifier fields `refuseMalformedIdentifier` shapes for this command:
 * every one but the operand the runtime handler shapes and answers in its own
 * code (`CommandDeclaration.runtimeShaped`). The agent envelope, which never
 * comes through here, reached SQL and faulted before that operand was the
 * handler's. Any other command naming the field is still answered here.
 */
function shapedHere(declaration: CommandDeclaration): readonly string[] {
  return IDENTIFIER_FIELDS.filter((field) => field !== declaration.runtimeShaped);
}
