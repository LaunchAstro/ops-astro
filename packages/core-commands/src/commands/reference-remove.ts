// SPDX-License-Identifier: AGPL-3.0-only
import {
  holdReadableReference,
  isUuid,
  referenceMissing,
  refuseCommand,
  type Session,
  type ScopeRequest,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { referenceAccess, referenceStillAllowed } from '../reads/reference-access.ts';
import { deploymentMediaStore, type CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { applied, refused, refusedRetaining, type HandlerOutcome } from './outcome.ts';
import type { CommandHandle, CommandResult } from './register-store.ts';

async function keepUnavailable(tx: TenantQuery, referenceId: string): Promise<HandlerOutcome> {
  await tx.query(
    `update public.client_references
      set upload_id = case when status = 'ready' then null else upload_id end,
          status = 'pending', scan_engine = null, scanned_at = null,
          updated_at = clock_timestamp()
      where business_id = $1 and id = $2`,
    [tx.businessId, referenceId],
  );
  return refusedRetaining(
    refuseCommand(
      'STORE_REFUSED',
      [],
      ['Removal could not be confirmed. The reference is unavailable. Try removing it again.'],
    ),
  );
}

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
  const denied =
    (await referenceStillAllowed(tx, context.session, row.client_id, action)) ??
    (await context.standsNow?.());
  if (denied !== undefined) return refused(denied);
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined)
    return refused(
      refuseCommand('MEDIA_STORE_OFF', [], ['The operator must configure reference storage.']),
    );
  let removed: boolean;
  try {
    const aborted =
      row.status === 'pending' && row.upload_id !== null
        ? await store.abort(row.object_key, row.upload_id)
        : true;
    removed = typeof aborted === 'boolean' && (await store.remove(row.object_key)) === true;
  } catch {
    return await keepUnavailable(tx, row.id);
  }
  if (!removed) return await keepUnavailable(tx, row.id);
  await tx.query('delete from public.client_references where business_id = $1 and id = $2', [
    tx.businessId,
    row.id,
  ]);
  return applied(null, null, { referenceId: row.id, clientId: row.client_id, removed: true });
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
