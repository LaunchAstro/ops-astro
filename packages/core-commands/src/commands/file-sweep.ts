// SPDX-License-Identifier: AGPL-3.0-only
//
// What a stored reference file still owes after the act that owed it is over (#4004), one pass of
// one business, as system work:
//
// - the audit entry of each verdict the scanner landed, and of each reopening. The scanner writes
//   no audit event: it reaches no table;
// - the stored object of a file the scan refused;
// - a removal that stopped part way, because the process ended or the store did not answer.
//
// Each piece is a transaction of its own, so one that fails takes back nothing of another and holds
// none back: the others have their turn, and the pass then fails with the first fault. At most one
// object is asked of the store for each of the last two. The store answers a removal of an object it
// no longer holds as done, so a pass that ended between the store's answer and its own commit is
// simply repeated.
//
// A pass waits for nobody: a row or a lock somebody holds is left for a later one. So each is asked
// for once, never waited for: under a pass's deadline every statement's lock limit is set anew to
// the time left (`deadline.ts`), and a limit set here would not hold. The business's chain and the
// scanner's one row are the exceptions, held by others for a statement or two.

import type { Database, ObjectTransfers, TenantQuery } from '../../../core-records/src/index.ts';
import { auditOwedScans } from './file-scan-audit.ts';
import { tellOfScanner } from './file-scanner-alerts.ts';
import { STUCK, WAITING, tellOf } from './file-sweep-telling.ts';
import { finishRemoval } from './reference-removal-finish.ts';

/** The longest a pass without a deadline waits for the chain or the scanner's row. */
const LOCK_WAIT_MS = 250;

export interface FileSweep {
  /** Verdicts and reopenings whose audit entry was written. */
  readonly audited: number;
  /** Refused files whose object the store no longer holds. */
  readonly objectsRemoved: number;
  /** Stopped removals taken to their end. */
  readonly removalsFinished: number;
  /** Refused files' objects and removals owed for over a day as the pass began. */
  readonly stuck: number;
  /** Files still not checked after an hour. */
  readonly waiting: number;
}

const lapsed = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === '55P03';

/** One piece in its own transaction, or `otherwise` when a lock it needs is somebody's. */
async function piece<T>(
  database: Database,
  businessId: string,
  otherwise: T,
  run: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  try {
    return await database.withBusiness(businessId, async (tx) => {
      await tx.query(`select set_config('lock_timeout', $1, true)`, [`${String(LOCK_WAIT_MS)}ms`]);
      return await run(tx);
    });
  } catch (cause) {
    if (lapsed(cause)) return otherwise;
    throw cause;
  }
}

/**
 * One refused file's object removed. A file refused as `missing` is never touched: an operator may
 * just have put it back, and is about to reopen it. Which of several goes first is left to chance,
 * so one object the store will not give up holds back no other.
 */
async function removeRefusedObject(tx: TenantQuery, store: ObjectTransfers): Promise<number> {
  const [owed] = await tx.query<{ readonly id: string; readonly object_key: string }>(
    `select s.id, s.object_key from public.file_scans s
       join public.client_references r
         on r.business_id = s.business_id and r.id = s.reference_id and r.status = 'refused'
      where s.business_id = $1 and s.state = 'refused' and s.refusal <> 'missing'
        and s.object_removed_at is null
      order by random() limit 1
        for update of s skip locked`,
    [tx.businessId],
  );
  if (owed === undefined) return 0;
  if ((await store.remove(owed.object_key).catch(() => false)) !== true) return 0;
  await tx.query(
    `update public.file_scans set object_removed_at = clock_timestamp()
      where business_id = $1 and id = $2`,
    [tx.businessId, owed.id],
  );
  return 1;
}

/**
 * One pass over one business. Without a store it writes what audit is owed and asks for nothing.
 * An audit entry that fails each time must not keep a refused file at the store, nor silence the
 * telling of it, so a piece's fault is thrown only once every piece has had its turn.
 */
export async function sweepFiles(
  database: Database,
  businessId: string,
  store: ObjectTransfers | undefined,
): Promise<FileSweep> {
  const faults: unknown[] = [];
  const turn = async (run: (tx: TenantQuery) => Promise<number>): Promise<number> => {
    try {
      return await piece(database, businessId, 0, run);
    } catch (cause) {
      faults.push(cause);
      return 0;
    }
  };
  const audited = await turn(auditOwedScans);
  // Told of without a store too: a deployment that lost its store is one way to be stuck.
  const stuck = await turn(async (tx) => await tellOf(tx, STUCK));
  const waiting = await turn(async (tx) => await tellOf(tx, WAITING));
  await turn(async (tx) => {
    await tellOfScanner(tx);
    return 0;
  });
  // The store last: one that is silent may use up the pass's time, and is what has to be told of.
  const objectsRemoved =
    store === undefined ? 0 : await turn(async (tx) => await removeRefusedObject(tx, store));
  const removalsFinished =
    store === undefined ? 0 : await turn(async (tx) => await finishRemoval(tx, store));
  if (faults.length > 0) throw faults[0];
  return { audited, objectsRemoved, removalsFinished, stuck, waiting };
}
