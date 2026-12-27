// SPDX-License-Identifier: AGPL-3.0-only
//
// Writing an audit event, and checking the chain.
//
// Every attempt writes one event, refusals included (minimum contract 4.2,
// audit row). That clause is what makes a deliberate cross-business probe
// visible to an operator while staying invisible to the prober: the caller
// sees `NOT_FOUND`, the chain records `WRONG_BUSINESS`.
//
// The position and the chain links are written
// by the trigger inside the same statement, from one formula the verifier also
// calls, because two copies of a hash formula produce a verifier that agrees
// with the writer about a chain neither computes correctly.

import { randomUUID } from 'node:crypto';
import type { TenantQuery, RefusalCode } from '../../../core-records/src/index.ts';
import type { OwnerResetKey } from '../../../core-records/src/authority/owner-reset-key.ts';
import type { Applied, FieldChanges } from './outcome.ts';
import { auditPayloadDigest, type AuditOutcome } from './audit-digest.ts';

export type { AuditOutcome } from './audit-digest.ts';

/** What the insert names for a column the trigger is about to write anyway. */
const PLACEHOLDER_HASH = '0'.repeat(64);

export interface AuditEvent {
  readonly actorId: string;
  readonly command: string;
  readonly operationId?: string | null;
  readonly outcome: AuditOutcome;
  readonly refusalCode?: RefusalCode | null;
  readonly subjectRecordId?: string | null;
  /** The request fingerprint; the writer keys it before it enters the audit chain. */
  readonly payloadDigest: string;
  /** For the owner's reset event alone (`owner-reset-key.ts`), which is refused without it. */
  readonly ownerResetKey?: OwnerResetKey;
  /** Only the keys a spoof attempt carried. Never the whole payload. */
  readonly attempted?: Readonly<Record<string, unknown>> | null;
  /**
   * The conversation that created the task, on the task's creation event
   * (AW-03). The command that creates a task from a conversation sets it.
   */
  readonly originConversationId?: string | null;
  /** The field names an applied write actually changed (P20). Absent is unknown, not unchanged. */
  readonly fieldChanges?: FieldChanges | null;
  /**
   * When a one-snapshot read's snapshot was taken (#2370): `task.read` only, and only the time
   * its own snapshot transaction read from the database, never a value from a request.
   */
  readonly servedAt?: Date | null;
  /**
   * Offered by a caller and ignored by the server. They are here so a test can
   * present them and watch them not persist; nothing in the product supplies
   * them, and the trigger overwrites all three.
   */
  readonly seq?: string;
  readonly prevHash?: string;
  readonly hash?: string;
}

export interface WrittenAuditEvent {
  readonly id: string;
  readonly seq: string;
  readonly hash: string;
}

export interface AuditEventRow {
  readonly id: string;
  readonly seq: string;
  readonly occurred_at: Date;
  readonly actor_id: string;
  readonly command: string;
  readonly operation_id: string | null;
  readonly outcome: AuditOutcome;
  readonly refusal_code: string | null;
  readonly subject_record_id: string | null;
  readonly payload_digest: string;
  readonly attempted: Readonly<Record<string, unknown>> | null;
  readonly prev_hash: string | null;
  readonly hash: string;
}

const NUL = String.fromCodePoint(0);
// With the `u` flag a paired surrogate is one code point and does not match.
const UNSTORABLE_UNIT = new RegExp(`${NUL}|[\\ud800-\\udfff]`, 'gu');

/**
 * A string that fits a jsonb column as the caller spelled it.
 *
 * A jsonb string cannot hold U+0000 or an unpaired surrogate: Postgres refuses
 * the insert (22P05, 22P02), and a refusal whose attempted value or echoed
 * name carried one became a fault, losing the refused row the audit exists to
 * keep. Those code units, and only those,
 * are written as the JSON escape a client would have sent for them. The
 * payload digest is taken over the value as received, so it still names the
 * exact attempt.
 */
function storableString(text: string): string {
  return text.replaceAll(
    UNSTORABLE_UNIT,
    (unit) => `\\u${(unit.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * A JSON value with every string, keys included, made storable in jsonb.
 *
 * Only plain objects and arrays are walked. Anything else (a `Date`, say) is
 * left for the driver to write as it always has.
 */
export function storable<T>(value: T): T {
  if (typeof value === 'string') return storableString(value) as T;
  if (Array.isArray(value)) return value.map((member: unknown) => storable(member)) as T;
  if (typeof value !== 'object' || value === null) return value;
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [storableString(key), storable(member)]),
  ) as T;
}

/**
 * An applied command's event, and one more for each other record its write
 * changed (`Applied.carried`), so that record's own history shows the change.
 * A person's command and an agent's call write them alike.
 */
export async function writeAppliedEvents(
  tx: TenantQuery,
  event: Pick<AuditEvent, 'actorId' | 'command' | 'operationId' | 'payloadDigest'>,
  outcome: Applied,
): Promise<void> {
  const applied = { ...event, outcome: 'applied' } as const;
  await writeAuditEvent(tx, {
    ...applied,
    subjectRecordId: outcome.auditSubjectId ?? outcome.recordId,
    originConversationId: outcome.originConversationId ?? null,
    fieldChanges: outcome.fieldChanges ?? null,
  });
  for (const other of outcome.carried ?? []) {
    // eslint-disable-next-line no-await-in-loop -- the chain takes one event at a time
    await writeAuditEvent(tx, {
      ...applied,
      subjectRecordId: other.recordId,
      fieldChanges: other.fieldChanges ?? null,
    });
  }
}

/** Write one event. The position, the link and the hash come back from the server. */
export async function writeAuditEvent(
  tx: TenantQuery,
  event: AuditEvent,
): Promise<WrittenAuditEvent> {
  // `seq`, `prev_hash` and `hash` are `not null`, so the insert has to name
  // them, and what it names is whatever the caller offered — a placeholder
  // when nothing was offered, which is what the product always sends. They
  // reach the server on purpose: the trigger overwrites all three, and a
  // column the insert never mentioned could not have been shown to be
  // overwritten.
  //
  // The origin conversation (0093), the changed field names (P20) and a
  // one-snapshot read's snapshot time (#2370) are named only when there are some: without them the insert is the one every
  // earlier schema takes, and each column's null is its default.
  const columns: readonly (readonly [column: string, type: string, value: unknown])[] = [
    ['origin_conversation_id', 'uuid', event.originConversationId ?? null],
    ['field_changes', 'jsonb', event.fieldChanges ?? null],
    ['served_at', 'timestamptz', event.servedAt ?? null],
  ];
  const optional = columns.filter(([, , value]) => value !== null);
  const rows = await tx.query<WrittenAuditEvent>(
    `insert into audit_events
       (business_id, id, actor_id, command, operation_id, outcome, refusal_code,
        subject_record_id, payload_digest, attempted, seq, prev_hash, hash${optional.map(([column]) => `, ${column}`).join('')})
     values ($1, $2, $3, $4, $5, $6, $7, $8::uuid, $9, $10, $11, $12, $13${optional.map(([, type], i) => `, $${14 + i}::${type}`).join('')})
     returning id, seq::text as seq, hash`,
    [
      tx.businessId,
      randomUUID(),
      event.actorId,
      event.command,
      event.operationId ?? null,
      event.outcome,
      event.refusalCode ?? null,
      event.subjectRecordId ?? null,
      auditPayloadDigest(tx.businessId, event),
      event.attempted === undefined || event.attempted === null ? null : storable(event.attempted),
      event.seq ?? '1',
      event.prevHash ?? null,
      event.hash ?? PLACEHOLDER_HASH,
      ...optional.map(([, , value]) => value),
    ],
  );
  const written = rows[0];
  if (written === undefined) throw new Error('writeAuditEvent: the insert returned no row');
  return written;
}

/** This business's chain, in order. */
export async function readAuditEvents(tx: TenantQuery): Promise<readonly AuditEventRow[]> {
  return await tx.query<AuditEventRow>(
    `select id, seq::text as seq, occurred_at, actor_id, command, operation_id, outcome,
            refusal_code, subject_record_id, payload_digest, attempted, prev_hash, hash
       from audit_events a
      where a.business_id = $1
      order by a.seq`,
    [tx.businessId],
  );
}

/** Every event about one record, for the history a task page draws. */
export async function readRecordAudit(
  tx: TenantQuery,
  recordId: string,
): Promise<readonly AuditEventRow[]> {
  return await tx.query<AuditEventRow>(
    `select id, seq::text as seq, occurred_at, actor_id, command, operation_id, outcome,
            refusal_code, subject_record_id, payload_digest, attempted, prev_hash, hash
       from audit_events a
      where a.business_id = $1 and a.subject_record_id = $2
      order by a.seq`,
    [tx.businessId, recordId],
  );
}

export type BreakReason = 'hash' | 'link' | 'gap';

export interface ChainReport {
  readonly intact: boolean;
  readonly length: number;
  /** The first position where the chain stops adding up, or nothing. */
  readonly firstBreak: { readonly seq: string; readonly reason: BreakReason } | undefined;
}

interface VerifyRow {
  readonly seq: string;
  readonly hash: string;
  readonly recomputed: string;
  readonly prev_hash: string | null;
  readonly previous_hash: string | null;
}

/**
 * Walk the chain and check three things, because a chain breaks three ways.
 *
 * A row changed after it was written no longer hashes to its stored hash. A
 * row whose `prev_hash` does not match the hash of the row before it has been
 * moved or reordered. And a missing row leaves a gap in the positions, which
 * is the break a per-row hash on its own cannot see — the surviving rows all
 * still hash correctly.
 */
export async function verifyAuditChain(tx: TenantQuery): Promise<ChainReport> {
  const rows = await tx.query<VerifyRow>(
    `select a.seq::text as seq,
            a.hash,
            public.audit_event_hash(a.prev_hash, a.business_id, a.seq, a.occurred_at, a.actor_id,
              a.command, a.operation_id, a.outcome, a.refusal_code, a.subject_record_id,
              a.payload_digest, a.attempted, a.origin_conversation_id, a.field_changes,
              a.served_at) as recomputed,
            a.prev_hash,
            lag(a.hash) over (order by a.seq) as previous_hash
       from audit_events a
      where a.business_id = $1
      order by a.seq`,
    [tx.businessId],
  );

  let expected = 1n;
  for (const row of rows) {
    if (BigInt(row.seq) !== expected) {
      return { intact: false, length: rows.length, firstBreak: { seq: row.seq, reason: 'gap' } };
    }
    if (row.hash !== row.recomputed) {
      return { intact: false, length: rows.length, firstBreak: { seq: row.seq, reason: 'hash' } };
    }
    if (row.prev_hash !== row.previous_hash) {
      return { intact: false, length: rows.length, firstBreak: { seq: row.seq, reason: 'link' } };
    }
    expected += 1n;
  }

  return { intact: true, length: rows.length, firstBreak: undefined };
}
