// SPDX-License-Identifier: AGPL-3.0-only
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import { payloadDigest } from '../../../core-digest/src/index.ts';
import { auditPayloadDigest } from './audit-digest.ts';
import { writeAuditEvent } from './audit.ts';
import type { Applied } from './outcome.ts';
import { comparablePayload } from './payload.ts';
import type { CommandHandle } from './register-store.ts';

export const REMOVAL_PREPARED = 'reference.remove_prepared';

/** The register's digest of a request to remove this reference, whoever sends it. */
export const removalDigest = (referenceId: string): string =>
  payloadDigest(comparablePayload({ command: 'reference.remove', referenceId }));

async function referenceRemovalDigest(
  tx: TenantQuery,
  actorId: string,
  operationId: string,
): Promise<string | undefined> {
  const [row] = await tx.query<{ readonly payload_digest: string }>(
    `select payload_digest from public.audit_events
      where business_id = $1 and actor_id = $2 and operation_id = $3
        and command = $4`,
    [tx.businessId, actorId, operationId, REMOVAL_PREPARED],
  );
  return row?.payload_digest;
}

/**
 * Whether a prepared removal holds this identity, and for this request. The audit row keeps the
 * writer's keyed fingerprint (`audit-digest.ts`), never the register's digest, so the request is
 * keyed the same way before the two are compared. Undefined when nothing is prepared.
 */
export async function preparedRemovalMatches(
  tx: TenantQuery,
  actorId: string,
  operationId: string,
  digest: string,
): Promise<boolean | undefined> {
  const stored = await referenceRemovalDigest(tx, actorId, operationId);
  if (stored === undefined) return undefined;
  const keyed = auditPayloadDigest(tx.businessId, {
    actorId,
    command: REMOVAL_PREPARED,
    payloadDigest: digest,
    outcome: 'applied',
  });
  return stored === keyed;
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
      command: REMOVAL_PREPARED,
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
