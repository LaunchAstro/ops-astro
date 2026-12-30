// SPDX-License-Identifier: AGPL-3.0-only
//
// The end of a reference's removal that stopped part way (#4004), and what the store must say
// before any removal ends. One piece of `sweepFiles`, in a transaction of its own.

import { createHash } from 'node:crypto';
import { payloadDigest } from '../../../core-digest/src/index.ts';
import {
  deleteReference,
  tryAdvisoryLock,
  type ObjectTransfers,
  type ReferenceRow,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { auditPayloadDigest } from './audit-digest.ts';
import { writeAuditEvent } from './audit.ts';
import { auditOwedScan, holdOwedScan, sweepWorker } from './file-scan-audit.ts';
import { REMOVAL_PREPARED, removalDigest } from './reference-removal-intent.ts';
import { registerAttempt } from './register-store.ts';

/** A removal this young may still be under way in the request that began it. */
const STOPPED_AFTER = '5 minutes';
export const FINISH_REMOVAL = 'reference.remove_finished';

/** Whether the store says that neither the upload nor the object is left. */
export async function removedFromStore(
  store: ObjectTransfers,
  row: { readonly object_key: string; readonly upload_id: string | null },
): Promise<boolean> {
  try {
    const aborted =
      row.upload_id === null ? true : await store.abort(row.object_key, row.upload_id);
    return typeof aborted === 'boolean' && (await store.remove(row.object_key)) === true;
  } catch {
    return false;
  }
}

interface Intent {
  readonly actor_id: string;
  readonly operation_id: string;
  readonly answered: boolean;
}

/**
 * The first removal prepared for this reference and never applied: who asked for it, and under
 * which identity. The preparation names no reference, so its keyed fingerprint is compared with
 * the one this reference's removal has for each person who prepared one.
 */
async function intentOf(tx: TenantQuery, referenceId: string): Promise<Intent | undefined> {
  const actors = await tx.query<{ readonly actor_id: string }>(
    `select distinct actor_id from public.audit_events where business_id = $1 and command = $2`,
    [tx.businessId, REMOVAL_PREPARED],
  );
  const digest = removalDigest(referenceId);
  const [intent] = await tx.query<Intent>(
    `select a.actor_id, a.operation_id, o.id is not null as answered
       from public.audit_events a
       join unnest($3::uuid[], $4::text[]) as asked (actor_id, fingerprint)
         on asked.actor_id = a.actor_id and asked.fingerprint = a.payload_digest
       left join public.operations o
         on o.business_id = a.business_id and o.actor_id = a.actor_id
        and o.operation_id = a.operation_id
      where a.business_id = $1 and a.command = $2 and o.outcome is distinct from 'applied'
      order by a.seq limit 1`,
    [
      tx.businessId,
      REMOVAL_PREPARED,
      actors.map((row) => row.actor_id),
      actors.map((row) =>
        auditPayloadDigest(tx.businessId, {
          actorId: row.actor_id,
          command: REMOVAL_PREPARED,
          payloadDigest: digest,
          outcome: 'applied',
        }),
      ),
    ],
  );
  return intent;
}

/**
 * One stopped removal finished, for the person who asked for it. Their right was judged as the
 * removal was prepared, and the file has been out of everyone's reach since, so nothing is judged
 * again here.
 *
 * The upload limits find a removed file's charge only through an applied receipt under a prepared
 * removal's own person and identity (`media-quota.ts`), so the end is written there. An identity
 * the store's refusal was already answered under keeps that answer for good; the end then goes
 * under an identity of the sweep's, prepared as any removal is.
 *
 * Locks as the removal itself takes them: the identity, the client, the reference. The scan's row
 * comes next, before the store is asked and before the chain: a pass that writes verdicts holds a
 * scan's row while it waits for the chain.
 */
// oxlint-disable-next-line max-lines-per-function -- one removal's end, its locks in their order
export async function finishRemoval(tx: TenantQuery, store: ObjectTransfers): Promise<number> {
  const [found] = await tx.query<{ readonly id: string }>(
    `select id from public.client_references
      where business_id = $1 and status = 'removing'
        and updated_at < clock_timestamp() - $2::interval
      order by random() limit 1`,
    [tx.businessId, STOPPED_AFTER],
  );
  if (found === undefined) return 0;
  const intent = await intentOf(tx, found.id);
  // Begun by hand, or prepared under a key this process no longer holds: whoever began it ends it.
  if (intent === undefined) return 0;
  const actorId = intent.actor_id;
  const operationId = intent.answered ? `reference.sweep:${found.id}` : intent.operation_id;
  const identity = createHash('sha256').update(operationId).digest('hex');
  const mine = `operation:${tx.businessId.toLowerCase()}:${actorId}:${identity}`;
  if (!(await tryAdvisoryLock(tx, mine))) return 0;
  await tx.query(
    `select 1 from public.clients c
      where c.business_id = $1 and c.id = (select client_id from public.client_references
                                            where business_id = $1 and id = $2)
        for update nowait`,
    [tx.businessId, found.id],
  );
  const [row] = await tx.query<ReferenceRow>(
    `select r.* from public.client_references r
      where r.business_id = $1 and r.id = $2 and r.status = 'removing'
        and r.updated_at < clock_timestamp() - $5::interval
        and not exists (select 1 from public.operations o
                         where o.business_id = $1 and o.actor_id = $3 and o.operation_id = $4)
        for update of r nowait`,
    [tx.businessId, found.id, actorId, operationId, STOPPED_AFTER],
  );
  // A person's own retry came first, or has just begun.
  if (row === undefined) return 0;
  await holdOwedScan(tx, row.id, 'nowait');
  // A store that refuses again leaves nothing behind: no preparation and no receipt, or the
  // sweep's identity would keep that refusal for good and no later pass could end the removal.
  if (!(await removedFromStore(store, row))) return 0;

  const digest = removalDigest(row.id);
  const worker = await sweepWorker(tx);
  await auditOwedScan(tx, row.id, worker);
  if (intent.answered) {
    await writeAuditEvent(tx, {
      actorId,
      command: REMOVAL_PREPARED,
      operationId,
      outcome: 'applied',
      payloadDigest: digest,
    });
  }
  const uploadCharge = await deleteReference(tx, row);
  const outcome = {
    recordId: null,
    revision: null,
    detail: { referenceId: row.id, clientId: row.client_id, removed: true },
  } as const;
  // The charge beside the answer, as the register keeps a removal's (`envelope.ts`).
  const kept = { command: 'reference.remove', ...outcome, uploadCharge } as const;
  await registerAttempt(tx, {
    operationId,
    command: 'reference.remove',
    actorId,
    digest,
    result: kept,
    recordId: null,
  });
  // The end is the worker's entry, under the identity the person asked with: read by that identity,
  // the chain shows who asked, what the store answered them, and that the sweep ended it. Nothing
  // says that the person did it again.
  await writeAuditEvent(tx, {
    actorId: worker,
    command: FINISH_REMOVAL,
    operationId: intent.operation_id,
    outcome: 'applied',
    subjectRecordId: row.id,
    payloadDigest: payloadDigest({ referenceId: row.id, finishedFor: actorId, operationId }),
  });
  return 1;
}
