// SPDX-License-Identifier: AGPL-3.0-only
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import { writeAuditEvent } from './audit.ts';
import type { Applied } from './outcome.ts';
import type { CommandHandle } from './register-store.ts';

export async function referenceRemovalDigest(
  tx: TenantQuery,
  actorId: string,
  operationId: string,
): Promise<string | undefined> {
  const [row] = await tx.query<{ readonly payload_digest: string }>(
    `select payload_digest from public.audit_events
      where business_id = $1 and actor_id = $2 and operation_id = $3
        and command = 'reference.remove_prepared'`,
    [tx.businessId, actorId, operationId],
  );
  return row?.payload_digest;
}

export async function preparedReferenceRemoval(
  tx: TenantQuery,
  session: Session,
  operationId: string,
  digest: string,
  outcome: Applied,
): Promise<CommandHandle> {
  if ((await referenceRemovalDigest(tx, session.actorId, operationId)) === undefined) {
    await writeAuditEvent(tx, {
      actorId: session.actorId,
      command: 'reference.remove_prepared',
      operationId,
      outcome: 'applied',
      payloadDigest: digest,
    });
  }
  return {
    command: 'reference.remove',
    recordId: outcome.recordId,
    revision: outcome.revision,
    detail: outcome.detail,
  };
}
