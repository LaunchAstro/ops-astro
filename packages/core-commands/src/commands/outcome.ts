// SPDX-License-Identifier: AGPL-3.0-only
//
// What a handler hands back to the envelope.
//
// A refusal is a value here rather than an exception, all the way down: the
// envelope has to be able to roll the handler's writes back and then record
// the refusal, and an exception would have taken the transaction with it. The
// two shapes are separate types rather than one union with a flag so that a
// handler cannot return a half-filled result and have it read as applied.

import type { DataWrite, UploadCharge } from '../../../core-records/src/index.ts';
import type { CommandName } from '../../../core-wire/src/index.ts';
import type { CommandRefusal } from './refusal.ts';

/**
 * The names of the fields an applied write actually changed, for its audit
 * event (P20, `audit_events.field_changes`). Names only, never a value; `[]`
 * is a write that changed nothing. Absent means unknown, not unchanged.
 */
export interface FieldChanges {
  readonly version: 1;
  readonly keys: readonly string[];
}

/**
 * Every command that owns a task field, and so records `FieldChanges` on its
 * applied audit event (P21), and `record.update`, which records the client
 * record fields it changed (#2642, S2650-2). The column's constraint (latest
 * in migration 20261208100000) lists the same commands; `field-writers.test.ts`
 * fails when the two lists or the handlers drift apart.
 */
export const FIELD_WRITES: readonly CommandName[] = [
  'task.update',
  'task.assign',
  'task.set_stage',
  'task.set_party',
  'task.set_scores',
  'task.set_adhoc',
  'task.set_category',
  'task.triage',
  'task.set_audience',
  'map.scope',
  'task.start',
  'task.complete',
  'task.reopen',
  'task.cancel',
  'task.restart',
  'task.set_state',
  'task.move',
  'task.reparent',
  'task.rank',
  'task.set_type',
  'task.claim',
  'task.set_blocking',
  'task.resolve',
  'task.close_out_of_scope',
  'task.restore',
  'record.update',
];

/**
 * A record a command changed or created besides the one it names, and what changed: absent
 * where the command is no field writer (`FIELD_WRITES`), as for the tasks a start lays out.
 */
export interface CarriedWrite {
  readonly recordId: string;
  readonly fieldChanges?: FieldChanges;
  /**
   * The transition the change went through, where that is another command's own: a done
   * onboarding step completes its task as `task.complete` does (#4240). Its event has this name.
   */
  readonly as?: CommandName;
}

export interface Applied {
  /** The record the command touched, or null where it touched no single one. */
  readonly recordId: string | null;
  /** The revision the caller may write against next. */
  readonly revision: number | null;
  /** What the command did, in values a client can read. Never the record. */
  readonly detail: Readonly<Record<string, unknown>>;
  /** The caller's own conversation a created task came from, for its audit event's origin (AW-03). */
  readonly originConversationId?: string;
  /**
   * The record the audit event names, where it is not `recordId`: a promote or
   * demote answers the class (the revision the caller writes against) and its
   * audit event names the mandate it filed or revoked (MP-14-10a).
   */
  readonly auditSubjectId?: string;
  /**
   * What a removed reference's start still counts for against the upload limits (#3187). The
   * register keeps it beside the answer; neither the answer nor a replay of it carries it.
   */
  readonly uploadCharge?: UploadCharge;
  /** Set only by a field writer: what its write changed (`appliedWrite`), or none (`appliedUnwritten`). */
  readonly fieldChanges?: FieldChanges;
  /**
   * The other records the write changed, each with what it changed: a moved
   * task's descendants, which take its board. Each gets an applied audit event
   * of its own, so its own history shows the change (#1207).
   */
  readonly carried?: readonly CarriedWrite[];
  /**
   * The act ended the caller's own access (C58, a manager ending their own),
   * so the envelope asks only whether the caller's session ended after it: the
   * membership it would find lost is what the act did. Set by the handler,
   * which alone knows whose access it ended.
   */
  readonly endsOwnAccess?: true;
  /**
   * The act ended the caller's own session (`session.end`, #2427), having
   * asked under the ending's keys that no ending came first, so the envelope
   * asks nothing more of the session: the ending it would find is the act's.
   */
  readonly endsOwnSession?: true;
  /**
   * The delegation whose credential the answer hands over, which the caller
   * did not present: a take of a launch. The agent's last judgement holds it
   * live after its last wait, as it holds a presented one (`agent-standing.ts`).
   */
  readonly handsOver?: string;
  /**
   * A judgement both paths ask last, after the caller's standing: the agent
   * path after its own standing waits (`agent-standing.ts`), the person path
   * at commit (`envelope.ts`). What the handler read before those waits may
   * have changed during them. A refusal rolls the work back. Set by the handler.
   */
  readonly lastCheck?: () => Promise<CommandRefusal | undefined>;
}

export interface Refused {
  readonly refusal: CommandRefusal;
  /**
   * The keys and values an attempt carried that it was not allowed to carry.
   * They go to the audit event and never to the response (T1-N4). Only the
   * offending keys: this is not a place to keep the payload.
   */
  readonly attempted?: Readonly<Record<string, unknown>>;
  /**
   * A refusal that wrote something the contract keeps.
   *
   * The ordinary rule is that a refusal leaves nothing behind, and it is held
   * by rolling the handler's savepoint back. `task.handback` is the exception,
   * under the runtime's R4: a stale holder's work was still really done, so the
   * runtime writes an append-only `handback_reports` row and *then* refuses,
   * and rolling that back would throw away the evidence the refusal exists to
   * preserve. The flag is on the refusal rather than on a list of codes
   * somewhere else, because the handler that wrote the row is the only thing
   * that knows it did.
   */
  readonly retains?: true;
  /**
   * A refusal that keeps the locks its handler took, to commit, and nothing
   * else. The handler rolled its own writes back to a savepoint taken after
   * those locks, so releasing its work savepoint keeps no row. The only one is
   * the invitation refused `LOGIN_HELD_ELSEWHERE` (`invitations.ts`): the
   * person's limit counts it, so its audit event is written under the
   * limiter's lock, which rolling back would have let go. Unlike `retains`,
   * the caller is not judged again at commit: the answer is the refusal.
   */
  readonly keepsLocks?: true;
  /**
   * The refusal as the register keeps it, when the answer names what only the
   * caller's rights at the time may see: a refused mention names a person to
   * an author who may see them, and keeps each one by the identifier as sent
   * (OW-037.1); or when it is about the session that sent it, which a replay
   * from a later sign-in does not share (a C52-A change whose session ended).
   * A replay answers the kept form, so a stored refusal carries nothing
   * protected.
   */
  readonly kept?: CommandRefusal;
}

export type HandlerOutcome = Applied | Refused;

/**
 * An agent row's outcome whose every success carries its `lastCheck`: the agent path waits on
 * its identity locks after the work returns (`agent-standing.ts`), and this type refuses a
 * success path that would skip the judgement after them.
 */
export type JudgedLast = Refused | (Applied & Required<Pick<Applied, 'lastCheck'>>);

export function applied(
  recordId: string | null,
  revision: number | null,
  detail: Readonly<Record<string, unknown>> = {},
): Applied {
  return { recordId, revision, detail };
}

/** The applied answer for a data write, carrying the keys it actually changed. */
export function appliedWrite(
  recordId: string,
  write: DataWrite,
  detail: Readonly<Record<string, unknown>> = {},
): Applied {
  return {
    ...applied(recordId, write.revision, detail),
    fieldChanges: { version: 1, keys: write.changed },
  };
}

/** The applied answer for a field writer that writes no field of its task: none changed. */
export function appliedUnwritten(
  recordId: string,
  detail: Readonly<Record<string, unknown>> = {},
): Applied {
  return { ...applied(recordId, null, detail), fieldChanges: { version: 1, keys: [] } };
}

export function refused(
  refusal: CommandRefusal,
  attempted?: Readonly<Record<string, unknown>>,
): Refused {
  return attempted === undefined ? { refusal } : { refusal, attempted };
}

/** A refusal whose writes are kept. See `Refused.retains`. */
export function refusedRetaining(
  refusal: CommandRefusal,
  attempted?: Readonly<Record<string, unknown>>,
): Refused {
  return attempted === undefined
    ? { refusal, retains: true }
    : { refusal, retains: true, attempted };
}

export function isRefused(outcome: HandlerOutcome): outcome is Refused {
  return 'refusal' in outcome;
}
