// SPDX-License-Identifier: AGPL-3.0-only
import {
  deleteReference,
  holdReadableReference,
  isUuid,
  referenceMissing,
  refuseCommand,
  type Session,
  type ScopeRequest,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { referenceAccess, referenceStillAllowed } from '../reads/reference-access.ts';
import { deploymentReferenceStore, type CommandContext } from './context.ts';
import { auditOwedScan, holdOwedScan } from './file-scan-audit.ts';
import type { RequestOf } from './handler-types.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { storeOff } from './reference-authority.ts';
import { removedFromStore } from './reference-removal-finish.ts';
import type { CommandHandle, CommandResult } from './register-store.ts';

const unavailable = () =>
  refused(
    refuseCommand(
      'STORE_REFUSED',
      [],
      ['Removal could not be confirmed. The reference is unavailable. Try removing it again.'],
    ),
  );

export async function removeClientReference(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'reference.remove'>,
): Promise<HandlerOutcome> {
  if (!isUuid(request.referenceId)) return refused(referenceMissing());
  const action = context.session.roleKey === null ? 'write' : 'manage';
  const reader = await referenceAccess(tx, context.session, action);
  if ('refused' in reader) return refused(reader);
  const row = await holdReadableReference(tx, request.referenceId.toLowerCase(), reader, true);
  if ('refused' in row) return refused(row);
  // Before the first question that takes the business's chain (`holdOwedScan`).
  await holdOwedScan(tx, row.id, 'waiting');
  const denied =
    (await referenceStillAllowed(tx, context.session, row.client_id, action)) ??
    (await context.standsNow?.());
  if (denied !== undefined) return refused(denied);
  const store = deploymentReferenceStore(tx.businessId);
  if (store === undefined) return refused(storeOff());
  if (context.preparingReferenceRemoval === true) {
    await tx.query(
      `update public.client_references
        set status = 'removing', refusal = null, scan_engine = null, scanned_at = null,
            updated_at = clock_timestamp()
        where business_id = $1 and id = $2`,
      [tx.businessId, row.id],
    );
    return applied(null, null, { referenceId: row.id, clientId: row.client_id, removing: true });
  }
  if (row.status !== 'removing') return unavailable();
  if (!(await removedFromStore(store, row))) return unavailable();
  // The scan's row goes with the reference, so what it still owes the chain is written first.
  await auditOwedScan(tx, row.id);
  const uploadCharge = await deleteReference(tx, row);
  return {
    ...applied(null, null, { referenceId: row.id, clientId: row.client_id, removed: true }),
    uploadCharge,
  };
}

export async function replayReferenceRemoval(
  tx: TenantQuery,
  session: Session,
  stored: CommandHandle,
): Promise<{ readonly released: CommandResult; readonly asked?: ScopeRequest }> {
  const clientId = stored.detail['clientId'];
  if (!isUuid(clientId)) return { released: referenceMissing() };
  const action = session.roleKey === null ? 'write' : 'manage';
  const denied = await referenceStillAllowed(tx, session, clientId, action);
  if (denied !== undefined) return { released: denied };
  return {
    released: stored,
    asked: { collection: 'questionnaire', action, scope: { kind: 'party', id: clientId } },
  };
}
