// SPDX-License-Identifier: AGPL-3.0-only
//
// Which read a name becomes, and everything that has to be true before it runs.
//
// The order is the commands' order, for the commands' reason. Authority first,
// so a caller with no grant learns nothing about whether the record exists; the
// read after it, so "denied" and "not there" are answered by different code
// paths and cannot be confused for each other.

import { accessEndedSince } from '../../../core-records/src/index.ts';
import type { TenantQuery, Session } from '../../../core-records/src/index.ts';
import {
  isCommandRefusal,
  refuseCommand,
  refuseNotFound,
  type CommandRefusal,
} from '../commands/refusal.ts';
import { readTaskSpine } from '../commands/context.ts';
import { declarationOf } from '../../../core-wire/src/index.ts';
import { payloadDigest } from '../../../core-digest/src/index.ts';
import {
  SYSTEM_OWNED_FIXES,
  claimedSystemFields,
  irrelevantIdentifiers,
} from '../commands/prepare.ts';
import { READ_IDENTIFIER_FIELDS } from '../commands/operands.ts';
import { writeAuditEvent } from '../commands/audit.ts';
import { keptReadAttempt } from '../commands/payload.ts';
import type { ReadOperands, ReadRequest, ReadResult } from './requests.ts';
import { READ_CATALOGUE, type ReadName, type ReadOf, type ReadRow } from './catalogue.ts';
import { DecisionIntegrityError } from './verified-decisions.ts';
import { ReadIntegrityFault } from './integrity-fault.ts';
import { canonicalIds } from './canonical-ids.ts';
import { grantRefusal } from './grant-check.ts';

export { ReadIntegrityFault } from './integrity-fault.ts';

export const READ_BODY_FIXES: readonly string[] = [
  'Send only the fields this read declares.',
  'A read about the business rather than one record takes no record identifier.',
];

/**
 * Every read, audited, in the caller's own transaction (I13).
 *
 * A read writes an audit event (`core-wire/src/surface.ts`), because the
 * accepted ledger asks for every successful and refused production operation
 * to be audited, and a read that leaves no trace
 * is the one way to look at a business's work without the business learning it
 * happened. The event is the same shape the commands write, through the same
 * `writeAuditEvent`, so the chain has one kind of row in it and the hash
 * covers a read exactly as it covers a write.
 *
 * `operation_id` is null: a read has nothing to replay, so there is no
 * identity to hold and inventing one would put a row in the register for
 * something that was never an attempt. The column is nullable for the refusals
 * that arrive before an identity, and this is the second thing it carries.
 *
 * It is written after the read rather than before it so the outcome is the
 * outcome, and no answer leaves without it: in the same transaction, or for
 * `task.read`, `given` its snapshot's read, the one after it (`snapshotRead`).
 *
 * The one exception is a successful read on a row the surface declares not
 * audited: a person's own preferences (CS-2.8). Its refusals are audited.
 */
export async function runRead(
  tx: TenantQuery,
  session: Session,
  request: ReadRequest,
  given?: ServedRead,
): Promise<ReadResult | CommandRefusal> {
  const served = given ?? (await servedWhileStanding(tx, session, request));
  const outcome = served.outcome;
  const refusal = isCommandRefusal(outcome) ? outcome : undefined;
  if (refusal === undefined && !declarationOf(request.read).audited) return outcome;
  await writeAuditEvent(tx, {
    actorId: session.actorId,
    command: request.read,
    operationId: null,
    outcome: refusal === undefined ? 'applied' : 'refused',
    refusalCode: refusal?.code ?? null,
    subjectRecordId: served.subjectRecordId,
    payloadDigest: payloadDigest(request),
    // Attempted fields are caller input. Keep their names without retaining private values.
    attempted: keptReadAttempt(served.attempted),
    servedAt: served.servedAt ?? null,
  });
  return outcome;
}

/**
 * A read served, then its login's ending read once more (C58): a login ended since it resolved is
 * refused as ended, whatever the read counted, and the refusal names no record it found. Its
 * grant checks ran read committed after resolution, so one of them may have counted a grant its
 * person was given after the ending; this later statement sees that ending (`accessEndedSince`).
 * `task.read`, handed in served from one snapshot that asked standing again, needs none.
 */
export async function servedWhileStanding(
  tx: TenantQuery,
  session: Session,
  request: ReadRequest,
): Promise<ServedRead> {
  const served = await serveUnaudited(tx, session, request);
  const ended = await accessEndedSince(tx, session);
  if (ended === undefined) return served;
  return { outcome: ended, subjectRecordId: null, attempted: served.attempted };
}

/** A read admitted and served, not yet audited: `runRead` audits it when given it. */
export async function serveUnaudited(
  tx: TenantQuery,
  session: Session,
  request: ReadRequest,
): Promise<ServedRead> {
  try {
    return await serveRead(tx, session, request);
  } catch (cause) {
    if (cause instanceof DecisionIntegrityError) throw new ReadIntegrityFault(cause);
    throw cause;
  }
}

/**
 * A read's answer and the record it was about.
 *
 * The two travel together because the audit row needs the second and the
 * caller needs the first, and the identifier the caller *presented* is not
 * the one the audit column takes: `task.read` may name a task by its key, and
 * `audit_events.subject_record_id` is a uuid. Writing the presented name into
 * it made the column raise `invalid input syntax for type uuid` and turned an
 * ordinary read by key into a 503, which is the defect this shape removes.
 *
 * It is `null` when nothing resolved -- an unknown key, or a read that is
 * about no single record at all. Null is the honest answer there: the read
 * happened and it looked at nothing, and inventing an identifier to fill the
 * column would make "who read this record" false.
 */
export interface ServedRead {
  readonly outcome: ReadResult | CommandRefusal;
  readonly subjectRecordId: string | null;
  /** Only the system-owned keys a payload claimed, with their values. */
  readonly attempted?: Readonly<Record<string, unknown>> | undefined;
  /** When the snapshot it was served from was taken: `task.read` only (`snapshotRead`, #2370). */
  readonly servedAt?: Date | undefined;
}

async function serveRead<K extends ReadName>(
  tx: TenantQuery,
  session: Session,
  request: ReadOf<K>,
): Promise<ServedRead> {
  const admission = await admit(tx, session, request);
  if (!('serve' in admission)) return admission;
  const outcome = await admission.serve();
  const disclosed = isCommandRefusal(outcome) ? undefined : admission.disclosed?.(outcome);
  return { outcome, subjectRecordId: admission.recordId ?? disclosed ?? null };
}

/**
 * Whether this session may make the read, asked exactly as `runRead` asks it
 * and answered without serving it or auditing it.
 *
 * It is for a check that returns no content to the person: the live channel's
 * recheck of a topic (C4 live-sync 6). Writing nothing is the point, since a
 * read event for every check of an open stream would be a record of who kept
 * which task open. A caller that shows the person anything calls `runRead`.
 */
export async function admitRead(
  tx: TenantQuery,
  session: Session,
  request: ReadRequest,
): Promise<{ readonly recordId: string | undefined } | CommandRefusal> {
  const admission = await admit(tx, session, request);
  if (!('serve' in admission)) return admission.outcome;
  // A list read decides a member's admission in its `serve` (catalogue #415):
  // asked here without serving, so this refuses what the read refuses.
  return (await admission.listRefusal?.()) ?? { recordId: admission.recordId };
}

/** Everything before the read is served: a refusal, with what its audit row names, or the way to serve it. */
async function admit<K extends ReadName>(
  tx: TenantQuery,
  session: Session,
  request: ReadOf<K>,
): Promise<Refused | Readied> {
  const declaration = declarationOf(request.read);
  const row: ReadRow<K> = READ_CATALOGUE[request.read];
  const body: Readonly<Record<string, unknown>> = request;

  // D06, on the read half, with the commands' own list and the commands' own
  // code. A read takes no command envelope, so `prepareCommand` never sees it,
  // and dropping the keys in silence is the answer the accepted ledger rules
  // out: a caller who believed they had set `actor_id` would get a `200` and
  // no correction, so the mistake would live in their client and this server
  // would look fine. It is first, before the spine is read and before
  // authority, because nothing about the business has been read yet and a
  // caller learns only that the field they sent is not theirs to send.
  // The installed system fields' keys are refused with them (root ruling 1).
  const claimed = await claimedSystemFields(tx, request);
  if (claimed !== undefined) {
    return {
      outcome: refuseCommand('FIELD_NOT_WRITABLE', claimed.keys, SYSTEM_OWNED_FIXES),
      subjectRecordId: null,
      attempted: claimed.values,
    };
  }
  // A target the read does not take is refused next, `COMMAND_BODY_INVALID`
  // as on the command path, before anything is looked up: the refusal is the
  // same for an own, a foreign and a fabricated identifier, so it tells the
  // caller nothing about any of them.
  const irrelevant = irrelevantIdentifiers(body, row.identifiers, READ_IDENTIFIER_FIELDS);
  if (irrelevant.length > 0) {
    return {
      outcome: refuseCommand('COMMAND_BODY_INVALID', irrelevant, READ_BODY_FIXES),
      subjectRecordId: null,
    };
  }
  // An absent or mistyped operand is refused next, before it reaches a bound
  // parameter and answers a fault (checklist B7). Here, rather than at the
  // HTTP boundary, it is audited like every other refused read (I13).
  const parsed = row.parse(body);
  if (!parsed.ok) return { outcome: parsed.refusal, subjectRecordId: null };
  const operands = canonicalIds(parsed.operands, row.identifiers);
  const readied = await ready(tx, session, row, operands);
  const refused = (outcome: CommandRefusal): Refused => ({
    outcome,
    subjectRecordId: readied.recordId ?? null,
  });

  // A list read decides a member's admission in its own `serve`, from the one
  // read of their grants that also filters its rows, so no grant can change
  // between the decision and the answer. An external party is checked here:
  // a share is a record-scoped read, and it opens the shared task, not a list.
  const listsWithin = row.authority === 'declared-within' && session.roleKey !== null;
  const judged = row.authority !== 'holds-any-grant' && row.authority !== 'self' && !listsWithin;
  const refusal = judged
    ? await grantRefusal(tx, session, row, declaration, operands, readied.recordId)
    : undefined;
  if (refusal !== undefined) return refused(refusal);
  if (!(await readied.admits())) return refused(refuseNotFound());
  return readied;
}

/** A read refused before it was served, and what its audit row names. */
interface Refused extends ServedRead {
  readonly outcome: CommandRefusal;
}

/** What a row has found before the grant check, and how it is served after it. */
interface Readied {
  readonly recordId: string | undefined;
  /** The row's own gate after the grant (`SpineRow.admits`); no gate admits. */
  readonly admits: () => Promise<boolean>;
  /** A list read's own admission (`SpineRow.listRefusal`); absent, it refuses nothing. */
  readonly listRefusal?: () => Promise<CommandRefusal | undefined>;
  readonly serve: () => Promise<ReadResult | CommandRefusal>;
  /** A business row's record its answer disclosed (`BusinessRow.disclosed`), for the audit. */
  readonly disclosed?: ((answer: ReadResult) => string | undefined) | undefined;
}

/**
 * The spine and the subject, read before authority for a row that asks for
 * them, in the order they always were. A business read reads neither.
 */
async function ready<K extends ReadName>(
  tx: TenantQuery,
  session: Session,
  row: ReadRow<K>,
  operands: ReadOperands[K],
): Promise<Readied> {
  if (!row.spine) {
    const business = row;
    return {
      recordId: undefined,
      admits: async () => await Promise.resolve(true),
      serve: async () => await business.serve(tx, session, operands),
      disclosed: business.disclosed,
    };
  }
  const spineRow = row;
  const spine = await readTaskSpine(tx);
  const recordId =
    spineRow.subject === undefined ? undefined : await spineRow.subject(tx, spine, operands);
  const { admits, listRefusal } = spineRow;
  return {
    recordId,
    admits: async () => admits === undefined || (await admits(tx, session, { spine, recordId })),
    listRefusal: async () =>
      listRefusal === undefined
        ? undefined
        : await listRefusal(tx, session, operands, { spine, recordId }),
    serve: async () => await spineRow.serve(tx, session, operands, { spine, recordId }),
  };
}
