// SPDX-License-Identifier: AGPL-3.0-only
//
// The audit entries of a file's scan (#4004). A verdict lands through a database function on a
// login that reaches no table, so it cannot write the business's chain itself. Its entry stays
// owed on the scan's own row, and a reopening's on its receipt, until the business's worker writes
// it: by the sweep, or by a removal, which takes the scan's row with it and so pays first.
//
// An entry names the reference and nothing of the file. What was seen (size, digest, the store's
// tag, engine) is in the entry's keyed fingerprint alone.

import { payloadDigest } from '../../../core-digest/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import { writeAuditEvent } from './audit.ts';
import { workerActor } from './conversation-lifecycle.ts';

/**
 * The business's worker, read without a lock where there is one: a removal may already hold the
 * business's chain, and `workerActor`'s own lock is taken before the chain everywhere else.
 */
export async function sweepWorker(tx: TenantQuery): Promise<string> {
  const [found] = await tx.query<{ readonly id: string }>(
    `select id from public.actors where business_id = $1 and kind = 'worker' order by id limit 1`,
    [tx.businessId],
  );
  return found?.id ?? (await workerActor(tx));
}

/** The most entries of each kind one pass writes, so it holds the business's chain briefly. */
const MOST = 20;

const VERDICTS = { clean: 'reference.scan_passed', refused: 'reference.scan_refused' } as const;
export const REOPENED = 'reference.scan_reopened';

interface Verdict {
  readonly scan_id: string;
  readonly reference_id: string;
  readonly state: keyof typeof VERDICTS;
  readonly refusal: string | null;
  readonly engine: string | null;
  readonly seen_bytes: string | null;
  readonly seen_digest: string | null;
  readonly seen_tag: string | null;
  /** To the microsecond: a file scanned again has another, and so an entry of its own. */
  readonly landed: string;
}

async function writeVerdict(tx: TenantQuery, worker: string, verdict: Verdict): Promise<void> {
  const { scan_id: scanId, reference_id: referenceId, state, landed, ...seen } = verdict;
  await writeAuditEvent(tx, {
    actorId: worker,
    command: VERDICTS[state],
    operationId: `file-scan:${scanId}:${landed}`,
    outcome: 'applied',
    subjectRecordId: referenceId,
    payloadDigest: payloadDigest({ scanId, referenceId, verdict: state, landed, ...seen }),
  });
}

const LANDED = (column: string): string =>
  `to_char(${column} at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS')`;

const OWED = `
  select id as scan_id, reference_id, state, refusal, engine, seen_bytes::text as seen_bytes,
         seen_digest, seen_tag, ${LANDED('landed_at')} as landed
    from public.file_scans
   where business_id = $1 and state in ('clean', 'refused') and audited_at is null`;

async function settle(tx: TenantQuery, owed: readonly Verdict[], worker: string): Promise<number> {
  for (const verdict of owed) {
    // oxlint-disable-next-line no-await-in-loop -- the chain takes one event at a time
    await writeVerdict(tx, worker, verdict);
    // oxlint-disable-next-line no-await-in-loop -- stamped with its own entry
    await tx.query(
      `update public.file_scans set audited_at = clock_timestamp()
        where business_id = $1 and id = $2`,
      [tx.businessId, verdict.scan_id],
    );
  }
  return owed.length;
}

interface Reopening {
  readonly id: string;
  readonly at: string;
  readonly reason: string;
  readonly told: boolean;
  readonly before_owed: boolean;
}

/** A reopening's receipt: first the verdict it set aside, if nobody told of it, then itself. */
async function settleReopening(
  tx: TenantQuery,
  row: Reopening & Verdict,
  worker: string,
): Promise<number> {
  const { id, at, reason, told, before_owed: beforeOwed, ...before } = row;
  if (beforeOwed) await writeVerdict(tx, worker, before);
  if (!told) {
    await writeAuditEvent(tx, {
      actorId: worker,
      command: REOPENED,
      operationId: `file-scan-reopened:${id}`,
      outcome: 'applied',
      subjectRecordId: before.reference_id,
      payloadDigest: payloadDigest({ reopeningId: id, scanId: before.scan_id, at, reason }),
    });
  }
  await tx.query(
    `update ops.file_scan_reopenings
        set was_audited_at = coalesce(was_audited_at, clock_timestamp()),
            audited_at = coalesce(audited_at, clock_timestamp())
      where business_id = $1 and id = $2`,
    [tx.businessId, id],
  );
  return (beforeOwed ? 1 : 0) + (told ? 0 : 1);
}

async function settleReopenings(
  tx: TenantQuery,
  worker: () => Promise<string>,
  referenceId?: string,
): Promise<number> {
  const owed = await tx.query<Reopening & Verdict>(
    `select id, to_char(reopened_at at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS') as at, reason,
            audited_at is not null as told, was_audited_at is null as before_owed,
            scan_id, reference_id, was_state as state, was_refusal as refusal,
            was_engine as engine, was_seen_bytes::text as seen_bytes,
            was_seen_digest as seen_digest, was_seen_tag as seen_tag,
            ${LANDED('was_landed_at')} as landed
       from ops.file_scan_reopenings
      where business_id = $1 and (audited_at is null or was_audited_at is null)
        and ($2::uuid is null or reference_id = $2)
      order by reopened_at, id limit ${String(MOST)}
        for update ${referenceId === undefined ? 'skip locked' : ''}`,
    [tx.businessId, referenceId ?? null],
  );
  if (owed.length === 0) return 0;
  const actorId = await worker();
  let written = 0;
  for (const row of owed) {
    // oxlint-disable-next-line no-await-in-loop -- the chain takes one event at a time
    written += await settleReopening(tx, row, actorId);
  }
  return written;
}

/** Every entry a pass finds owed in this business, oldest first, up to its limit. */
export async function auditOwedScans(tx: TenantQuery): Promise<number> {
  const reopened = await settleReopenings(tx, async () => await sweepWorker(tx));
  const owed = await tx.query<Verdict>(
    `${OWED} order by landed_at, id limit ${String(MOST)} for update skip locked`,
    [tx.businessId],
  );
  if (owed.length === 0) return reopened;
  return reopened + (await settle(tx, owed, await sweepWorker(tx)));
}

/**
 * Holds this reference's scan and the reopenings still owed for it. A removal takes them after the
 * reference and before anything that takes the business's chain: a sweep holds scans' rows while it
 * waits for the chain, so asking for them the other way round could stop both.
 */
export async function holdOwedScan(
  tx: TenantQuery,
  referenceId: string,
  taken: 'waiting' | 'nowait',
): Promise<void> {
  const lock = taken === 'nowait' ? 'for update nowait' : 'for update';
  await tx.query(
    `select 1 from ops.file_scan_reopenings
      where business_id = $1 and reference_id = $2
        and (audited_at is null or was_audited_at is null)
      order by reopened_at, id ${lock}`,
    [tx.businessId, referenceId],
  );
  await tx.query(
    `select 1 from public.file_scans where business_id = $1 and reference_id = $2 ${lock}`,
    [tx.businessId, referenceId],
  );
}

/** What this reference's scan still owes, before a removal takes the scan's row away. */
export async function auditOwedScan(
  tx: TenantQuery,
  referenceId: string,
  worker?: string,
): Promise<void> {
  const reopened = await settleReopenings(
    tx,
    async () => worker ?? (await sweepWorker(tx)),
    referenceId,
  );
  const owed = await tx.query<Verdict>(`${OWED} and reference_id = $2 for update`, [
    tx.businessId,
    referenceId,
  ]);
  if (reopened + owed.length === 0) return;
  await settle(tx, owed, worker ?? (await sweepWorker(tx)));
}
