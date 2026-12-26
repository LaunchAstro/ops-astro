// SPDX-License-Identifier: AGPL-3.0-only
//
// The command envelope. Every command goes through it and none of them can
// choose not to.
//
// It owns five things, and each one is here rather than in a command because a
// rule held in one command is a rule the next command forgets:
//
// 1. **The repeat-request identity.** Required, shaped, and looked up before
//    any work. The same identity with the same payload replays the original
//    result; with a different payload it is refused `OPERATION_ID_REUSED`.
// 2. **`expected_revision`.** Required on every command with an existing
//    record to be stale against, compared against the server's own revision.
// 3. **Authority.** Checked inside the serving transaction through T1c's
//    grants, so a revocation bites on the next call rather than soon.
// 4. **The audit event.** Written on every attempt: applied, refused,
//    replayed, and the ones that raised. The one exception is an applied
//    attempt on a row the surface declares not audited (a person's own
//    preference, CS-2.8), and the replay of one; its refusals are audited.
//    A client.import preview or unchanged match rolls its entire call back,
//    including audit evidence; a preview's database fault records nothing.
// 5. **Atomicity of a refusal.** The handler's writes sit inside a savepoint
//    that is rolled back the moment it refuses, so a command cannot half-apply
//    and then say no. That is a mechanism rather than a convention: a handler
//    that writes before it checks still cannot leave the write behind.
//
// The one thing it does not own is authority *semantics*. Which action a
// command needs is on its declaration and the decision is T1c's; the envelope
// asks and reports. No authority check lives only here, and none lives only in
// the transport above it.

import { replayReferenceImport } from './reference-import-replay.ts';
import { referenceImportDatabase } from './reference-import-preview.ts';
import { boundReferenceLockWaits } from './reference-lock-waits.ts';
import { keepReferenceReceipt, replayReferenceUpload } from './reference-replay.ts';
import { replayReferenceRemoval } from './reference-remove.ts';
import { preparedReferenceRemoval, preparedRemovalMatches } from './reference-removal-intent.ts';
import { createHash } from 'node:crypto';
import {
  advisoryLock,
  ENDED_FIXES,
  sessionEndedSince,
  standingOf,
  withSession,
} from '../../../core-records/src/index.ts';
import type {
  BusinessId,
  Database,
  TenantQuery,
  ScopeRequest,
  Session,
  VerifiedSubject,
  EntryPoint,
} from '../../../core-records/src/index.ts';
import { declarationOf } from '../../../core-wire/src/index.ts';
import {
  crashPointAfterCommit,
  delegationCredentialKeys,
} from '../../../core-runtime/src/index.ts';
import type { CommandDeclaration } from '../../../core-wire/src/index.ts';
import { storable, writeAppliedEvents, writeAuditEvent, type AuditEvent } from './audit.ts';
import { firstClientGate } from './first-client-gate.ts';
import {
  asCallerVisible,
  isCommandRefusal,
  refuseCommand,
  type CommandRefusal,
} from './refusal.ts';
import { replayIssue } from './credential-write.ts';
import {
  isRetryableViolation,
  lookupAttempt,
  registerAttempt,
  type CommandHandle,
  type CommandResult,
  type RegisteredAttempt,
} from './register-store.ts';
import { keptAttempt, requestDigest, storedDigestMatches, type DigestOwner } from './payload.ts';
import {
  hasIdentity,
  type CommandRequest,
  type IdentifiedRequest,
  type UncheckedRequest,
} from './requests.ts';
import { handleCommand } from './handlers.ts';
import { isRefused, refused, type Applied, type Refused } from './outcome.ts';
import { leaseLapsed } from './lease-replay.ts';
import { pickupReceiptBinding } from './pickup-receipt.ts';
import { REVISION_FIXES, askedAtCommit, expectedRevisionOf, prepareCommand } from './prepare.ts';
import { refuseNotThisClientsContact } from './contact-door.ts';
import { importCommandRunner } from './client-import-runner.ts';
import { clientImportTransaction } from './client-import-transaction.ts';

const IDENTITY_FIXES: readonly string[] = [
  'Send an operation_id: 8 to 200 characters of letters, digits, dot, colon, dash or underscore.',
  'Present the same one to retry the same request, and a new one for a new attempt.',
];

const NO_KEYRING_FIXES: readonly string[] = [
  'This deployment holds no delegation credential keyring to digest a secret under.',
  'It is not a permission problem and retrying will not change it.',
];

/** Whoever the call is attributed to: a person's actor or an agent's. */
export interface Caller {
  readonly actorId: string;
}

/**
 * What one entry does differently, the rest of a call being the same on both
 * prefixes: the identity check, the register lookup, the replay and the
 * settling are `enter`'s, once. An entry either refuses the call before its
 * identity is read (the agent's reach), or releases a stored answer and runs a
 * fresh attempt its own way.
 */
export type Entry =
  | { readonly outside: CommandRefusal }
  | (Replaying & {
      /** A request the register has not seen, carrying a usable identity. */
      readonly attempt: (request: IdentifiedRequest, digest: string) => Promise<CommandResult>;
    });

/** How an entry answers a request the register already holds. */
export interface Replaying {
  /**
   * A stored success as the rights held now release it: an answer in its
   * place, a refusal, or nothing when it goes out as stored.
   */
  readonly release: (
    stored: CommandHandle,
    request: IdentifiedRequest,
  ) => Promise<CommandResult | Refused | undefined>;
  /**
   * A released success's last judgement, asked after the replay's audit
   * event, whose chain wait is its last: what `release` read before that
   * wait may have changed during it. A refusal takes the event back; a fresh
   * success replaces the released answer without rewriting the receipt.
   */
  readonly lastCheck?:
    ((request: IdentifiedRequest) => Promise<CommandResult | undefined>) | undefined;
}

/**
 * The part of every call that is the same on both prefixes, in this order:
 * the entry's own exclusion, the repeat-request identity, the register lookup
 * and the replay, then the entry's attempt.
 */
export async function enter(
  tx: TenantQuery,
  caller: Caller,
  request: UncheckedRequest,
  entry: Entry,
): Promise<CommandResult> {
  const keys = delegationCredentialKeys();
  const owner = { businessId: tx.businessId, actorId: caller.actorId };
  const { digest, unkeyed } = requestDigest(owner, request, keys);
  if ('outside' in entry) return await settle(tx, caller, request, digest, entry.outside, 'none');
  // The identity first, because an attempt with no identity is not an attempt
  // the register can hold, and it is still an attempt the chain records.
  // `hasIdentity` asks `typeof` first, and it is not belt and braces.
  // `RegExp.prototype.test` coerces its argument to a string, so an omitted
  // `operationId` -- the field an ordinary HTTP caller leaves out most easily
  // -- would coerce to the nine-character `"undefined"` and pass the pattern,
  // and a number or a one-element array would pass as the string it prints as.
  if (!hasIdentity(request)) {
    const refusal = refuseCommand('OPERATION_ID_REQUIRED', [], IDENTITY_FIXES);
    return await settle(tx, caller, request, digest, refusal, 'none');
  }
  // A secret's value cannot be compared without the keyring, so the attempt
  // is refused before the register: held, its value-free digest would answer
  // every later value under this identity with this refusal.
  if (unkeyed) {
    const refusal = refuseCommand(
      'DEPENDENCY_NOT_LANDED',
      [request.command, 'delegation keyring'],
      NO_KEYRING_FIXES,
    );
    return await settle(tx, caller, request, digest, refusal, 'unheld');
  }
  // One request per identity at a time, before any lock the command takes: a
  // second waits here, then reads the first's record, so nothing the first
  // does can wait on the second's (#932). The id is the caller's text, so it
  // is digested: no caller can choose a key that collides with another lock.
  const identity = createHash('sha256').update(request.operationId).digest('hex');
  await advisoryLock(tx, `operation:${tx.businessId.toLowerCase()}:${caller.actorId}:${identity}`);
  // One register for both prefixes, keyed on the caller's own actor, so a
  // pickup retried after a lost response replays the lease it already holds.
  const seen = await lookupAttempt(tx, caller.actorId, request.operationId);
  if (seen !== undefined) return await replay(tx, caller, request, digest, seen, entry);
  return (
    (await reusedRemovalIdentity(tx, caller, request, digest)) ??
    (await entry.attempt(request, digest))
  );
}

/**
 * A prepared reference removal holds its identity before any final receipt: another request
 * under that identity is refused as reused, and the same one goes on to settle it.
 */
async function reusedRemovalIdentity(
  tx: TenantQuery,
  caller: Caller,
  request: IdentifiedRequest,
  digest: string,
): Promise<CommandResult | undefined> {
  const matches = await preparedRemovalMatches(tx, caller.actorId, request.operationId, digest);
  if (matches !== false) return undefined;
  return await settle(
    tx,
    caller,
    request,
    digest,
    refuseCommand('OPERATION_ID_REUSED', ['reference.remove'], REUSED_FIXES),
    'registered',
  );
}

/**
 * Run one command inside an open transaction whose business is set and whose
 * session is resolved.
 *
 * The transaction is the caller's, which is what lets the worker and the HTTP
 * boundary reach the same operation without either of them owning it.
 */
export async function runCommand(
  tx: TenantQuery,
  session: Session,
  entryPoint: EntryPoint,
  request: UncheckedRequest,
  /** The person's sign-in, asked again once the handler has done its work. */
  presented?: VerifiedSubject,
  /** The agent credential the call stands on, judged again then too (`credential-envelope.ts`). */
  credentialLapsed?: StillStanding,
  preparingReferenceRemoval = false,
): Promise<CommandResult> {
  const declaration = declarationOf(request.command);
  const standing: Standing = { presented, credentialLapsed, preparingReferenceRemoval };
  // What the replay's door asked and released, asked again after its audit wait.
  let replayAsked: ScopeRequest | undefined;
  let replayStored: CommandHandle | undefined;
  return await enter(tx, session, request, {
    release: async (stored) => {
      const withheld = await withheldNow(tx, session, entryPoint, request, declaration, stored);
      replayAsked = withheld.asked;
      replayStored = stored;
      return withheld.released;
    },
    // A replay is a call (#2307): its stored success goes out only to a caller
    // the door would let in after its last wait, judged as a fresh write is,
    // a lease command's only while its lease is still the caller's (#2332),
    // and a pickup's receipt only while the lease it took is.
    lastCheck: async (identified) =>
      (await standsNow(tx, session, identified, declaration, standing, replayAsked, true)) ??
      (await leaseLapsed(tx, declaration, identified, {
        claimant: 'person',
        actorId: session.actorId,
      })) ??
      (declaration.name === 'task.pickup' && replayStored !== undefined
        ? (await unboundPickup(tx, session, replayStored))?.refusal
        : undefined),
    attempt: async (identified, digest) => {
      if (declaration.targetsExistingRecord && typeof expectedRevisionOf(identified) !== 'number') {
        const refusal = refuseCommand('EXPECTED_REVISION_REQUIRED', [], REVISION_FIXES);
        return await settle(tx, session, identified, digest, refusal);
      }
      return await attempt(tx, session, entryPoint, identified, digest, declaration, standing);
    },
  });
}

/** A refusal for a caller whose standing ended while the command waited, or nothing. */
export type StillStanding = (tx: TenantQuery) => Promise<CommandRefusal | undefined>;

/** What the caller stands on, asked again after the command's last wait. */
interface Standing {
  readonly preparingReferenceRemoval: boolean;
  readonly presented: VerifiedSubject | undefined;
  readonly credentialLapsed: StillStanding | undefined;
}

/**
 * The whole of a call: open the transaction, resolve the session, run the
 * command — and deal with the two things that can only be dealt with out here.
 *
 * **Why recovery is at the transaction boundary and not at a savepoint.** This
 * driver rejects the whole `begin` promise on the first statement error even
 * when the error is caught and the savepoint is rolled back: the statement can
 * be recovered from, and then the wrapper rolls the transaction back anyway.
 * Proved against this server. So a raised statement cannot be retried inside
 * the transaction that raised it, and an audit event for it cannot be written
 * there either — it would roll back with the failure it was recording.
 *
 * That gives two rules, both here:
 *
 * 1. **A unique violation is retried once, in a fresh transaction.** Two
 *    shapes of race resolve through the same rule. Two callers presenting one
 *    operation identity at once now queue at `enter`'s door (#932), so the
 *    second reads the first's committed row and replays; the unique index is
 *    the backstop, and its loser's retry reads the row and replays.
 *    Two creates at once: both counted the same `key`, the loser was refused
 *    by `record_unique_values`, and the retry counts again and takes the next
 *    number — which is the retry T1e's handback asked this part for.
 * 2. **An attempt that raised still writes its audit event**, in a transaction
 *    of its own, because "every attempt writes an audit event" has to include
 *    the attempts that broke. It carries no message: a message may carry a
 *    value.
 *
 * A second collision propagates. Two failures on a re-read counter is a
 * different problem — a high-water mark is the fix, and it is a table this
 * slice does not have — and a retry loop would hide it.
 */
export async function executeCommand(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  entryPoint: EntryPoint,
  // Typed callers and unchecked bodies alike: either is parsed against its row.
  request: CommandRequest | UncheckedRequest,
): Promise<CommandResult> {
  database = referenceImportDatabase(database, request);
  const result = await retryOnce(
    async () => {
      if (request.command === 'reference.remove') {
        const prepared = await callOnce(database, businessId, presented, entryPoint, request, true);
        if (isCommandRefusal(prepared) || prepared.detail['removing'] !== true) return prepared;
      }
      return await callOnce(database, businessId, presented, entryPoint, request);
    },
    // Only when the fault is actually being handed to the caller. A review
    // found the earlier order leaving a `failed` event beside the `applied`
    // one every time a retry won, which reads as two attempts.
    async (cause) => await recordFailure(database, businessId, presented, request, cause),
  );
  // Committed: the crash seam's one place on this entry (T2c1), inert unless a test names it.
  await crashPointAfterCommit(
    request.command,
    isCommandRefusal(result) ? undefined : result.detail,
    process.env,
  );
  return result;
}

/**
 * `run`, and once more in a fresh attempt when the first lost a race
 * `isRetryableViolation` names. Both entries take it: the person entry
 * (`executeCommand`) and the agent entry (`agent-envelope.ts`).
 *
 * One retry, never more. Any other failure, or a second retryable one, goes to
 * `onFinalFailure` when there is one and then propagates.
 */
export async function retryOnce<T>(
  run: () => Promise<T>,
  onFinalFailure?: (cause: unknown) => Promise<void>,
): Promise<T> {
  for (let attempts = 0; ; attempts += 1) {
    try {
      // A retry is sequential by definition: the second attempt exists only
      // because the first one lost, and it has to read what the winner wrote.
      // oxlint-disable-next-line no-await-in-loop
      return await run();
    } catch (cause) {
      if (attempts === 0 && isRetryableViolation(cause)) continue;
      // oxlint-disable-next-line no-await-in-loop
      if (onFinalFailure !== undefined) await onFinalFailure(cause);
      throw cause;
    }
  }
}

async function callOnce(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  entryPoint: EntryPoint,
  request: UncheckedRequest,
  preparingReferenceRemoval = false,
): Promise<CommandResult> {
  const outcome = await withSession(database, businessId, presented, async (tx, session) => {
    await boundReferenceLockWaits(tx, request.command);
    const run = async () =>
      await runCommand(
        tx,
        session,
        entryPoint,
        request,
        presented,
        undefined,
        preparingReferenceRemoval,
      );
    return request.command === 'client.import'
      ? await clientImportTransaction(tx, request, run)
      : await run();
  });
  // An unresolved login has no actor to attribute an audit event to, and
  // `audit_events.actor_id` is not null. The refusal is returned as it is; the
  // gap is recorded in the handback rather than papered over with a fabricated
  // actor.
  if (isCommandRefusal(outcome)) return asCallerVisible(outcome);
  return outcome;
}

/**
 * One event for an attempt that raised, in its own transaction.
 *
 * If this write itself fails there is nothing useful to do about it here, and
 * the original fault is the one the caller has to see, so the second failure
 * is attached as the cause of a warning rather than replacing it. A caller
 * never sees this function; the chain does.
 */
async function recordFailure(
  database: Database,
  businessId: BusinessId,
  presented: VerifiedSubject,
  request: UncheckedRequest,
  original: unknown,
): Promise<void> {
  // A CSV preview never persists an attempt, including after its transaction failed.
  if (request.command === 'client.import' && request['apply'] !== true) return;
  try {
    await withSession(database, businessId, presented, async (tx, session) => {
      await boundReferenceLockWaits(tx, request.command);
      await writeAuditEvent(tx, {
        actorId: session.actorId,
        command: request.command,
        operationId: hasIdentity(request) ? request.operationId : null,
        outcome: 'failed',
        payloadDigest: failedDigest({ businessId, actorId: session.actorId }, request),
      });
      return undefined;
    });
  } catch (secondary) {
    console.warn(
      `executeCommand: the failed attempt at ${request.command} could not be recorded ` +
        `(${describeFault(secondary)}); the attempt itself failed with ${describeFault(original)}`,
    );
  }
}

/**
 * What a log may say about a fault: the driver's code and constraint, or the
 * error's class. Never the message, which can quote what a caller sent.
 */
export function describeFault(cause: unknown): string {
  const fault: Readonly<Record<string, unknown>> =
    typeof cause === 'object' && cause !== null ? (cause as Record<string, unknown>) : {};
  const code =
    bounded(fault['code'], FAULT_CODE) ?? bounded(fault['name'], IDENTIFIER) ?? 'unknown';
  const constraint = bounded(fault['constraint_name'], IDENTIFIER);
  return constraint === undefined ? code : `${code} on ${constraint}`;
}

function bounded(value: unknown, shape: RegExp): string | undefined {
  return typeof value === 'string' && shape.test(value) ? value : undefined;
}

// A SQLSTATE (`22P02`) or a runtime's code (`ECONNREFUSED`); an identifier or class name.
const FAULT_CODE = /^[0-9A-Z_]{1,40}$/u;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u;

/**
 * The digest a `failed` event carries.
 *
 * A payload with no canonical form (a non-finite number from a direct caller;
 * the HTTP door refuses one before this) is often why the attempt failed, and
 * taking its digest again would throw inside the fallback and lose the event
 * with it. It gets the all-zero digest instead, which the
 * column's shape admits and no SHA-256 of a payload will realistically be.
 */
export function failedDigest(owner: DigestOwner, request: UncheckedRequest): string {
  try {
    return requestDigest(owner, request, delegationCredentialKeys()).digest;
  } catch {
    return UNREPRESENTABLE_DIGEST;
  }
}

const UNREPRESENTABLE_DIGEST = '0'.repeat(64);

const REUSED_FIXES: readonly string[] = [
  'This identity already carries a different request. Use a new operation_id.',
  'The first result stands; returning it for a second payload would hide your bug.',
];

/**
 * A request the register already holds: refused when the body differs, else
 * the stored answer as the rights held now release it. The register row stays
 * as it was: the operation happened, and nothing here repeats it.
 */
async function replay(
  tx: TenantQuery,
  caller: Caller,
  request: IdentifiedRequest,
  digest: string,
  seen: RegisteredAttempt,
  entry: Replaying,
): Promise<CommandResult> {
  // The command name is part of the compared payload, so one identity used
  // for two different commands differs here without a second comparison. A
  // separate check on `seen.command` could not fail under mutation, so it
  // would be a claim about the digest rather than a check on the request.
  if (!sameRequest(tx, caller, request, digest, seen.payload_digest)) {
    const refusal = refuseCommand('OPERATION_ID_REUSED', [seen.command], REUSED_FIXES);
    // The register already holds this identity, so nothing is written to it.
    return await settle(tx, caller, request, digest, refusal, 'registered');
  }

  // The original result, returned exactly. A caller cannot tell a replay from
  // the first call, which is the point; the chain can, which is also the point.
  const { stored, subject } = keptApart(seen.result);
  // A stored refusal carries nothing protected (`Refused.kept`: a refusal
  // naming what only the caller's rights then could see is kept without it,
  // so its replay names less than the first answer). A stored success is released
  // only to the rights held now: a revocation bites on the next call, and a
  // replay is a call.
  const released = isCommandRefusal(stored) ? undefined : await entry.release(stored, request);
  if (released !== undefined && isCommandRefusal(released)) {
    return await settle(tx, caller, request, digest, released, 'registered');
  }
  if (released !== undefined && 'refusal' in released) {
    const { refusal, attempted } = released;
    return await settle(tx, caller, request, digest, refusal, 'registered', attempted);
  }
  const ended = await replayed(tx, caller, request, digest, { stored, subject }, entry);
  if (ended === undefined) return released ?? stored;
  if (!isCommandRefusal(ended)) return ended;
  return await settle(tx, caller, request, digest, ended, 'registered');
}

/**
 * A replay's audit event, then a released success's last check: the event's
 * trigger waits on the business's audit chain, the replay's last wait. Its
 * refusal takes the event back.
 */
async function replayed(
  tx: TenantQuery,
  caller: Caller,
  request: IdentifiedRequest,
  digest: string,
  { stored, subject }: { stored: CommandResult; subject: string | null },
  { lastCheck }: Replaying,
): Promise<CommandResult | undefined> {
  const last = isCommandRefusal(stored) ? undefined : lastCheck;
  if (last !== undefined) await tx.query('savepoint command_replay');
  if (isCommandRefusal(stored) || declarationOf(request.command).audited) {
    await writeAuditEvent(tx, {
      actorId: caller.actorId,
      command: request.command,
      operationId: request.operationId,
      outcome: 'replayed',
      refusalCode: isCommandRefusal(stored) ? stored.code : null,
      subjectRecordId: subject,
      payloadDigest: digest,
    });
  }
  if (last === undefined) return undefined;
  const ended = await last(request);
  await tx.query(
    ended !== undefined && isCommandRefusal(ended)
      ? 'rollback to savepoint command_replay'
      : 'release savepoint command_replay',
  );
  return ended;
}

/**
 * Whether a stored digest is this request's: equal, or for a sealed body the
 * same value digested under another held key or before values were keyed.
 */
function sameRequest(
  tx: TenantQuery,
  caller: Caller,
  request: IdentifiedRequest,
  digest: string,
  stored: string,
): boolean {
  if (stored === digest) return true;
  const owner = { businessId: tx.businessId, actorId: caller.actorId };
  return storedDigestMatches(owner, request, delegationCredentialKeys(), stored);
}

/** A success as the register keeps it: the answer, and beside it what no answer carries. */
type KeptHandle = CommandHandle & Pick<Applied, 'auditSubjectId' | 'uploadCharge'>;

/** A promote's or demote's audit names the mandate (`auditSubjectId`); its replay names it too. */
const keptOf = (handle: CommandHandle, { auditSubjectId, uploadCharge }: Applied): KeptHandle => ({
  ...withoutSecret(keepReferenceReceipt(handle.command, handle)),
  ...(auditSubjectId === undefined ? {} : { auditSubjectId }),
  ...(uploadCharge === undefined ? {} : { uploadCharge }),
});

/** The stored answer, and the record its audit event named (null for a refusal). */
function keptApart(result: unknown): { stored: CommandResult; subject: string | null } {
  const kept = result as CommandRefusal | KeptHandle;
  if (isCommandRefusal(kept)) return { stored: kept, subject: null };
  const { auditSubjectId, uploadCharge: _charge, ...stored } = kept;
  return { stored, subject: auditSubjectId ?? stored.recordId };
}

/**
 * The refusal a stored success answers with now, or nothing when it goes out
 * as stored, and what the door asked to say so (`lastCheck` asks it again).
 *
 * The same preparation a fresh call takes, with the target's revision left
 * out: the scope, the R4 rule and the grant decision are the ones the first
 * call answered to, and the revision is the one thing the first call itself
 * moved. Nothing is locked but a map-admitted create's parent, held `for share`
 * as a fresh create holds it, and the access lock in the command's mode; the handler does not run.
 *
 * An agent credential's issue (API-2) goes out with its secret derived again
 * while the credential is the caller's and live (`replayIssue`).
 *
 * A pickup's receipt is its lease, so it is released only while that lease is
 * still the caller's claim, as the agent pickup replay asks (`agent-replay.ts`,
 * step 3), at release and again after the replay's last wait (`lastCheck`).
 */
async function withheldNow(
  tx: TenantQuery,
  session: Session,
  entryPoint: EntryPoint,
  request: UncheckedRequest,
  declaration: CommandDeclaration,
  stored: CommandHandle,
): Promise<{
  readonly released: CommandResult | Refused | undefined;
  readonly asked?: ScopeRequest | undefined;
}> {
  const prepared = await prepareCommand(tx, session, entryPoint, request, {
    ...declaration,
    targetsExistingRecord: false,
  });
  if ('refusal' in prepared) return { released: prepared };
  // S0-5 (#2691): asked where `work()` asks it, after authority, so a shut
  // gate withholds a stored success as it refuses a fresh attempt. The
  // register keeps the success: the gate open again, it answers as stored.
  const shut = await firstClientGate(tx, declaration.name, request);
  if (shut !== undefined) return { released: refused(shut) };
  const { asked } = prepared;
  if (declaration.name === 'reference.import')
    return { released: await replayReferenceImport(tx, session, stored), asked };
  if (declaration.name === 'reference.remove') {
    return await replayReferenceRemoval(tx, session, stored);
  }
  if (
    declaration.name === 'reference.upload_start' ||
    declaration.name === 'reference.upload_parts'
  ) {
    return { released: await replayReferenceUpload(tx, session, stored, declaration.name), asked };
  }
  if (declaration.name === 'credential.issue') {
    return { released: await replayIssue(tx, session, stored), asked };
  }
  if (declaration.name !== 'task.pickup') return { released: undefined, asked };
  return { released: await unboundPickup(tx, session, stored), asked };
}

/**
 * Whether the receipt is still this person's claim, by the step the agent
 * pickup replay takes too (`pickupReceiptBinding`), on a lease no delegation
 * holds.
 */
async function unboundPickup(
  tx: TenantQuery,
  session: Session,
  stored: CommandHandle,
): Promise<Refused | undefined> {
  const binding = await pickupReceiptBinding(tx, {
    holderActorId: session.actorId,
    delegationId: null,
    receipt: stored.detail,
  });
  return 'refusal' in binding ? refused(binding.refusal) : undefined;
}

async function attempt(
  tx: TenantQuery,
  session: Session,
  entryPoint: EntryPoint,
  request: IdentifiedRequest,
  digest: string,
  declaration: CommandDeclaration,
  standing: Standing,
): Promise<CommandResult> {
  await tx.query('savepoint command_attempt');
  try {
    const worked = await attemptWork(tx, session, entryPoint, request, declaration, standing);
    const answer =
      standing.preparingReferenceRemoval &&
      request.command === 'reference.remove' &&
      !isRefused(worked.outcome)
        ? await preparedReferenceRemoval(tx, session, request.operationId, digest, worked.outcome)
        : await answerOf(tx, session, request, digest, declaration, worked.outcome);
    // The handler and the audit chain can wait on locks after the door let the
    // call in, and the caller's standing can end in that wait: the session
    // signed out, the access ended (C58), which a person's own write holds no
    // access lock against, or a grant, step-up or credential expired. Writes
    // re-check at commit (OWNER-3 A, #1011): after the last wait, a caller the
    // door would now refuse keeps nothing, and the refusal holds no operation
    // id, so a caller let back in can retry it. An act that ended the caller's
    // own access is asked only about its session: the lost membership is the
    // act, and a sign-out while it waited is not.
    const ended = await refusedAtCommit(tx, session, request, declaration, standing, worked);
    if (ended === undefined) return answer;
    await tx.query('rollback to savepoint command_attempt');
    return await settle(tx, session, request, digest, ended, 'none');
  } catch (cause) {
    // The savepoint is rolled back so the statement log reads honestly, and
    // then the fault leaves: this driver has already condemned the
    // transaction, so the audit event and any retry belong to
    // `executeCommand`, which has a transaction of its own to write them in.
    await tx.query('rollback to savepoint command_attempt').catch(() => undefined);
    throw cause;
  }
}

/**
 * The refusal a write that keeps something meets after its last wait, or
 * nothing: the caller's standing, then the success's own last check.
 */
async function refusedAtCommit(
  tx: TenantQuery,
  session: Session,
  request: IdentifiedRequest,
  declaration: CommandDeclaration,
  standing: Standing,
  { outcome, asked }: Worked,
): Promise<CommandRefusal | undefined> {
  if (isRefused(outcome) && outcome.retains !== true) return undefined;
  const ended =
    !isRefused(outcome) && outcome.endsOwnSession === true
      ? undefined
      : isRefused(outcome) || outcome.endsOwnAccess !== true
        ? await standsNow(tx, session, request, declaration, standing, asked)
        : standing.presented === undefined
          ? undefined
          : await signedOut(tx, session);
  // A success's own last judgement (its lease, say) is asked after the
  // caller's standing, as the agent path asks it (`agent-standing.ts`).
  return ended ?? (isRefused(outcome) ? undefined : await outcome.lastCheck?.());
}

/**
 * The door's refusal of this caller now, or nothing: the sign-in first, then
 * the credential, then the grant and step-up the door asked.
 *
 * The sign-in is asked with its session's ending keys held to commit, after
 * the business's audit chain key, in the one order an ending takes them
 * (`ending-keys.ts`): a sign-out either committed before this read and
 * refuses the write, or waits for the write to commit (#1291). An unaudited
 * write (a preference) takes the chain key here; an audited one already holds it.
 */
async function standsNow(
  tx: TenantQuery,
  session: Session,
  request: IdentifiedRequest,
  declaration: CommandDeclaration,
  { presented, credentialLapsed }: Standing,
  asked: ScopeRequest | undefined,
  /** A replay's, which applied no act: its grant is asked on authority writes too. */
  replaying = false,
): Promise<CommandRefusal | undefined> {
  if (presented !== undefined) {
    await advisoryLock(tx, tx.businessId.toLowerCase());
    const ended = await signedOut(tx, session);
    if (ended !== undefined) return ended;
    const signedIn = await standingOf(tx, presented, 'required');
    if ('refused' in signedIn) return signedIn;
  }
  return (
    (await credentialLapsed?.(tx)) ??
    (await askedAtCommit(tx, session, request, declaration, asked, replaying))
  );
}

/** Whether the session ended since it was resolved, refused as the door would refuse it (C58). */
async function signedOut(tx: TenantQuery, session: Session): Promise<CommandRefusal | undefined> {
  if (!(await sessionEndedSince(tx, session))) return undefined;
  return refuseCommand('AUTH_SESSION_EXPIRED', [], ENDED_FIXES);
}

/** The attempt's answer: a refusal registered and settled, or the applied row and its audit. */
async function answerOf(
  tx: TenantQuery,
  session: Session,
  request: IdentifiedRequest,
  digest: string,
  declaration: CommandDeclaration,
  outcome: Applied | Refused,
): Promise<CommandResult> {
  if (isRefused(outcome)) {
    const { refusal, attempted } = outcome;
    // A step-up refusal (C59) applied nothing and holds no operation id: the
    // same operation sent again once stepped up is judged afresh (`unheld`).
    if (refusal.code === 'STEP_UP_REQUIRED') {
      return await settle(tx, session, request, digest, refusal, 'unheld', attempted);
    }
    // The register stores what the caller was **shown**, not the refusal the
    // operation produced. A replay returns the stored result verbatim, so
    // storing the untranslated one would hand a second caller an audit-only
    // code the first caller never saw — the one mechanism the visibility
    // column exists for, defeated on the replay path. A review found this.
    const kept = outcome.kept ?? outcome.refusal;
    await register(tx, session, request, digest, asCallerVisible(kept), null);
    return await settle(tx, session, request, digest, refusal, 'registered', attempted);
  }
  const handle: CommandHandle = {
    command: request.command,
    recordId: outcome.recordId,
    revision: outcome.revision,
    detail: outcome.detail,
  };
  await register(tx, session, request, digest, keptOf(handle, outcome), outcome.recordId);
  if (!declaration.audited) return handle;
  await writeAppliedEvents(
    tx,
    {
      actorId: session.actorId,
      command: request.command,
      operationId: request.operationId,
      payloadDigest: digest,
    },
    outcome,
  );
  return handle;
}

/**
 * The handler's writes, inside a savepoint of their own.
 *
 * A refusal cannot leave a partial write behind: the savepoint is rolled back
 * the moment the handler says no, before anything records the refusal, so a
 * handler that writes before it checks still cannot half-apply.
 *
 * Client import relies on this boundary when a later nested command refuses:
 * all earlier client, contact, fact and link writes must roll back together.
 */
async function attemptWork(
  tx: TenantQuery,
  session: Session,
  entryPoint: EntryPoint,
  request: IdentifiedRequest,
  declaration: CommandDeclaration,
  standing: Standing,
): Promise<Worked> {
  await tx.query('savepoint command_work');
  const worked = await work(tx, session, entryPoint, request, declaration, standing);
  const { outcome } = worked;
  await tx.query(
    // A refusal rolls back, except the one that kept something on purpose:
    // `Refused.retains` is set by a handler that wrote a row the contract
    // retains alongside the refusal, and rolling back would discard it;
    // `Refused.keepsLocks` by one that undid its own writes and keeps its locks.
    isRefused(outcome) && outcome.retains !== true && outcome.keepsLocks !== true
      ? 'rollback to savepoint command_work'
      : 'release savepoint command_work',
  );
  return worked;
}

/** The command's outcome, and what the door asked to let it in. */
interface Worked {
  readonly outcome: Applied | Refused;
  readonly asked?: ScopeRequest | undefined;
}

/**
 * The preparation, the first-client gate and then the command, which is all
 * that is inside the savepoint. The preparation hands back the request parsed
 * against its row's operands, and the command is given that and never the body.
 */
async function work(
  tx: TenantQuery,
  session: Session,
  entryPoint: EntryPoint,
  request: IdentifiedRequest,
  declaration: CommandDeclaration,
  standing: Standing,
): Promise<Worked> {
  const prepared = await prepareCommand(tx, session, entryPoint, request, declaration);
  if ('refusal' in prepared) return { outcome: prepared };
  // #2644: past the grant at the client, the person named must be its contact.
  // Here and not in the preparation a replay shares: a replay answers as stored.
  const notContact = await refuseNotThisClientsContact(tx, declaration.name, request);
  if (notContact !== undefined) return { outcome: refused(notContact) };
  // S0-5: after authority, before the handler touches anything.
  const shut = await firstClientGate(tx, declaration.name, prepared.request);
  if (shut !== undefined) return { outcome: refused(shut) };
  // The commit's own judgement, for a write that must ask it before it acts outside the database.
  const standsNowEarly = async (): Promise<CommandRefusal | undefined> =>
    await standsNow(tx, session, request, declaration, standing, prepared.asked);
  const outcome = await handleCommand(
    tx,
    {
      ...prepared,
      standsNow: standsNowEarly,
      ...(declaration.name === 'client.import' && session.credentialScope === undefined
        ? {
            importCommand: importCommandRunner(
              tx,
              async (inner) => await runCommand(tx, session, entryPoint, inner, standing.presented),
            ),
          }
        : {}),
      ...(standing.preparingReferenceRemoval ? { preparingReferenceRemoval: true as const } : {}),
    },
    prepared.request,
  );
  return { outcome, asked: prepared.asked };
}

/**
 * The handle as the register keeps it. An agent credential's secret (API-2) is
 * in the first answer alone: the row keeps it null, and the issuer's replay
 * derives it again (`replayIssue`).
 */
function withoutSecret(handle: CommandHandle): CommandHandle {
  if (!('credential' in handle.detail)) return handle;
  return { ...handle, detail: { ...handle.detail, credential: null } };
}

/** One register row for this request, whatever it came to. */
export async function register(
  tx: TenantQuery,
  caller: Caller,
  request: IdentifiedRequest,
  digest: string,
  result: CommandHandle | CommandRefusal,
  recordId: string | null,
): Promise<void> {
  await registerAttempt(tx, {
    operationId: request.operationId,
    command: request.command,
    actorId: caller.actorId,
    digest,
    result,
    recordId,
  });
}

/**
 * Where a refusal's identity stands: `register` writes the register row,
 * `registered` means the register already holds this identity, `unheld` that
 * the audit names it and the register keeps nothing for it, and `none` that
 * the request carried no usable identity to hold.
 *
 * A step-up refusal is `unheld`. Held, it would answer its operation with the
 * refusal for good, even once stepped up, and a caller retrying a lost answer
 * could not tell it from a stored success the same check withholds, which a
 * new operation would apply twice.
 */
export type IdentityStanding = 'register' | 'registered' | 'unheld' | 'none';

/**
 * Record the refusal, then hand the caller the version they are allowed to
 * see. The one way a refusal is settled on either prefix.
 */
export async function settle(
  tx: TenantQuery,
  caller: Caller,
  request: UncheckedRequest,
  digest: string,
  refusal: CommandRefusal,
  standing: IdentityStanding = 'register',
  attempted?: Readonly<Record<string, unknown>>,
  kept?: CommandRefusal,
): Promise<CommandRefusal> {
  // A name can echo a key the caller sent, and `registerAttempt` stores it in
  // the form `storable` gives. The caller is answered with that form, so a
  // replay's bytes are the first answer's, unless the register keeps a form
  // that names less (`Refused.kept`).
  const visible = storable(asCallerVisible(refusal));
  const identified = standing !== 'none' && hasIdentity(request) ? request : undefined;
  if (standing === 'register' && identified !== undefined) {
    const stored = kept === undefined ? visible : storable(asCallerVisible(kept));
    await register(tx, caller, identified, digest, stored, null);
  }
  await writeRefusedAuditEvent(tx, {
    actorId: caller.actorId,
    command: request.command,
    operationId: identified === undefined ? null : identified.operationId,
    refusalCode: refusal.code,
    subjectRecordId: null,
    payloadDigest: digest,
    attempted: keptAttempt(request.command, attempted),
  });
  return visible;
}

/** The one writer of a refused audit row; a refusal's audit is settled here. */
export async function writeRefusedAuditEvent(
  tx: TenantQuery,
  event: Omit<AuditEvent, 'outcome'>,
): Promise<void> {
  await writeAuditEvent(tx, { ...event, outcome: 'refused' });
}
