// SPDX-License-Identifier: AGPL-3.0-only
import {
  holdReadableReference,
  isUuid,
  referenceMissing,
  refuseCommand,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { referenceAccess, referenceStillAllowed } from '../reads/reference-access.ts';
import { deploymentMediaStore, type CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';

const failed = () =>
  refused(refuseCommand('STORE_REFUSED', [], ['The reference was kept. Try removing it again.']));

export async function removeClientReference(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'reference.remove'>,
): Promise<HandlerOutcome> {
  if (!isUuid(request.referenceId)) return refused(referenceMissing());
  const action = context.session.roleKey === null ? 'write' : 'manage';
  const reader = await referenceAccess(tx, context.session, action);
  const row = await holdReadableReference(tx, request.referenceId.toLowerCase(), reader, true);
  if ('refused' in row) return refused(row);
  const denied =
    (await referenceStillAllowed(tx, context.session, row.client_id, action)) ??
    (await context.standsNow?.());
  if (denied !== undefined) return refused(denied);
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined)
    return refused(
      refuseCommand('MEDIA_STORE_OFF', [], ['The operator must configure reference storage.']),
    );
  try {
    if (row.status === 'pending' && row.upload_id !== null) {
      const aborted = await store.abort(row.object_key, row.upload_id);
      if (typeof aborted !== 'boolean') return failed();
    }
    if ((await store.remove(row.object_key)) !== true) return failed();
  } catch {
    return failed();
  }
  await tx.query('delete from public.client_references where business_id = $1 and id = $2', [
    tx.businessId,
    row.id,
  ]);
  return applied(null, null, { referenceId: row.id, removed: true });
}
