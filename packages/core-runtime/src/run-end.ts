// SPDX-License-Identifier: AGPL-3.0-only
//
// `run.end`, the worker's own stop for what only it can see (#1623 R1): it names a code, and the
// server derives the outcome and records it in this transaction. Under `acquire` (the run, the
// lease, its delegation) it reads the lease and fence again on the locked clock; a lease that
// moved or ran out is an ordinary refusal that writes nothing. The command layer answers it as a
// retained refusal and judges the login, session and delegation after this last wait
// (`agent-standing.ts`): one revoked or ended meanwhile rolls it all back.

import { retireAttempt, type StoppedAs } from '../../core-custody/src/index.ts';
import type { TenantQuery } from '../../core-records/src/index.ts';
import { isWorkerEndCode, type WorkerEndCode } from '../../core-wire/src/index.ts';
import { identityOf, type FileIdentity } from './definitions.ts';
import { configuredInstructionSource } from './instruction-root.ts';
import { leaseReason } from './lease-ownership.ts';
import { acquire } from './locks.ts';
import { refuse, type RuntimeResult } from './refusals.ts';

export interface RunEndRequest {
  readonly leaseId: string;
  readonly fence: number;
  readonly endCode: unknown;
  /** The agent holding the lease, and the delegation its credential resolved to. */
  readonly holderActorId: string;
  readonly delegationId: string;
}

const notOwned = (): RuntimeResult<never> =>
  refuse('LEASE_NOT_OWNED', leaseReason('not_owned'), 'End only the work your own lease holds.');

const notShown = (code: WorkerEndCode): RuntimeResult<never> =>
  refuse(
    'TRANSITION_NOT_PERMITTED',
    `the run's own records do not show ${code}`,
    'End the run with the code its records show, or carry on with the work.',
  );

/** The worker's stop, recorded as its attempt's outcome, with the work retired. */
export async function endRun(
  tx: TenantQuery,
  request: RunEndRequest,
): Promise<RuntimeResult<StoppedAs>> {
  const { endCode, leaseId, delegationId } = request;
  if (!isWorkerEndCode(endCode)) {
    return refuse(
      'TRANSITION_NOT_PERMITTED',
      'that is not a code a worker may end its run with',
      'Name one of the worker end codes; the server derives the outcome.',
    );
  }
  // Unlocked, for the lock set only: everything is read again under the locks.
  const [found] = await tx.query<{ run_id: string }>(
    'select run_id from public.leases where business_id = $1 and id = $2 and delegation_id = $3',
    [tx.businessId, leaseId, delegationId],
  );
  if (found === undefined) return notOwned();
  await acquire(tx, [
    { lockClass: 'run', id: found.run_id },
    { lockClass: 'lease', id: leaseId },
    { lockClass: 'delegation', id: delegationId },
  ]);
  const [held] = await tx.query<{ run_id: string; live: boolean }>(
    `select run_id, state = 'live' and expires_at > clock_timestamp() as live
       from public.leases
      where business_id = $1 and id = $2 and fence = $3 and holder_actor_id = $4
        and delegation_id = $5`,
    [tx.businessId, leaseId, request.fence, request.holderActorId, delegationId],
  );
  if (held === undefined) return notOwned();
  if (!held.live) {
    return refuse('LEASE_EXPIRED', leaseReason('expired'), 'Its stop is already recorded.');
  }
  if (!(await shown(tx, endCode, held.run_id, leaseId))) return notShown(endCode);
  // The worker's claim never outranks what the server saw: an open call decides the stop.
  const stopped = await retireAttempt(tx, { leaseId, delegationId }, endCode, true);
  if (stopped === undefined) return notOwned();
  return { ok: true, value: stopped };
}

/** Whether the server's records show the claimed code. A lost answer or a worker-seen call limit
 * needs a call still open, which then decides the stop (`OPEN_CALL_AT_STOP`, with the call limit
 * kept as its cause and a lost answer not, being itself unknown). With none open, a call limit
 * needs the attempt's latest call settled; a lost answer any settled call of the lease. Refused
 * after one, the lease would run out and the sweep start the step again, that call paid and its
 * tools run twice; recorded, it waits for a person. A definition mismatch needs the pinned read's
 * own mismatch; the rest are facts only the worker sees. */
async function shown(
  tx: TenantQuery,
  code: WorkerEndCode,
  runId: string,
  leaseId: string,
): Promise<boolean> {
  if (code === 'ANSWER_LOST' || code === 'CALL_LIMIT_REACHED') {
    const [calls] = await tx.query<{ open: boolean; settled: boolean; latest: string | null }>(
      `select exists (select 1 from public.model_calls
                       where business_id = $1 and lease_id = $2
                         and state in ('dispatched', 'liability_unknown')) as open,
              exists (select 1 from public.model_calls
                       where business_id = $1 and lease_id = $2 and state = 'settled') as settled,
              (select state from public.model_calls
                where business_id = $1 and lease_id = $2 and state <> 'refused'
                order by call_ordinal desc nulls last, accepted_at desc, id desc
                limit 1) as latest`,
      [tx.businessId, leaseId],
    );
    if (calls?.open === true) return true;
    return code === 'ANSWER_LOST' ? calls?.settled === true : calls?.latest === 'settled';
  }
  if (code === 'DEFINITION_MISMATCH') return await pinnedMismatch(tx, runId);
  return true;
}

/** The run's pinned bootstrap file, read now, differs from the identity it was pinned at. */
async function pinnedMismatch(tx: TenantQuery, runId: string): Promise<boolean> {
  const [pin] = await tx.query<{ path: string; manifest: readonly FileIdentity[] }>(
    `select path, manifest from public.run_definition_pins
      where business_id = $1 and run_id = $2 and ref_kind = 'bootstrap_file'`,
    [tx.businessId, runId],
  );
  const source = configuredInstructionSource();
  if (pin === undefined || source === undefined) return false;
  const bytes = await source.read(pin.path);
  if (bytes === undefined) return false;
  const expected = pin.manifest.find((entry) => entry.path === pin.path);
  const identity = identityOf(pin.path, bytes);
  return expected?.digest !== identity.digest || expected.size !== identity.size;
}
