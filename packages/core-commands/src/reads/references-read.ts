// SPDX-License-Identifier: AGPL-3.0-only
import {
  countReferences,
  holdReadableReference,
  holdReferenceClient,
  listReferences,
  isUuid,
  referenceMissing,
  refuseCommand,
  type Session,
  type TenantQuery,
  type CommandRefusal,
} from '../../../core-records/src/index.ts';
import { deploymentMediaStore } from '../commands/context.ts';
import { invalid } from '../commands/operands.ts';
import type { ReferenceListResult, ReferenceSignedResult } from './client-read-operands.ts';
import { referenceAccess, referenceStillAllowed } from './reference-access.ts';
import type { ReadRow } from './read-row.ts';

const failed = () => refuseCommand('STORE_REFUSED', [], ['Try downloading the reference again.']);

export type { ReferenceListResult, ReferenceSignedResult };

export async function serveReferenceList(
  tx: TenantQuery,
  session: Session,
  clientId: string,
  action: 'read' | 'manage' = 'read',
): Promise<ReferenceListResult | CommandRefusal> {
  const reader = await referenceAccess(tx, session, action);
  if ('refused' in reader) return reader;
  if (!reader.allClients && !reader.clients.includes(clientId)) return referenceMissing();
  const denied =
    (await holdReferenceClient(tx, clientId, false)) ??
    (await referenceStillAllowed(tx, session, clientId, action));
  if (denied !== undefined) return denied;
  // A person who may remove references here sees a removal that stopped part way, to retry it.
  const remover = await referenceAccess(tx, session, 'manage');
  const removing =
    !('refused' in remover) && (remover.allClients || remover.clients.includes(clientId));
  return {
    ok: true,
    clientId,
    uploads: deploymentMediaStore(tx.businessId) === undefined ? 'off' : 'open',
    references: await listReferences(tx, clientId, reader, removing),
  };
}

export async function signReferenceDownload(
  tx: TenantQuery,
  session: Session,
  referenceId: string,
  action: 'read' | 'manage' = 'read',
): Promise<ReferenceSignedResult | CommandRefusal> {
  const reader = await referenceAccess(tx, session, action);
  if ('refused' in reader) return reader;
  const row = await holdReadableReference(tx, referenceId, reader, false);
  if ('refused' in row) return row;
  const denied = await referenceStillAllowed(tx, session, row.client_id, action);
  if (denied !== undefined) return denied;
  if (row.status !== 'ready' || row.scan_engine === null || row.scanned_at === null)
    return refuseCommand(
      'REFERENCE_NOT_READY',
      [],
      ['Finish the upload and its scan before downloading.'],
    );
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined)
    return refuseCommand('MEDIA_STORE_OFF', [], ['The operator must configure reference storage.']);
  try {
    const signed = await store.signRead(row.object_key, 60, undefined, 'attachment');
    if ('refused' in signed || signed.method !== 'GET') return failed();
    const url = new URL(signed.url);
    const life = Number(url.searchParams.get('X-Amz-Expires'));
    if (
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.searchParams.get('response-content-disposition') !== 'attachment' ||
      !Number.isInteger(life) ||
      life < 1 ||
      life > 60 ||
      !url.searchParams.has('X-Amz-Signature')
    )
      return failed();
    return { ok: true, referenceId, url: signed.url, method: 'GET', expiresAt: signed.expiresAt };
  } catch {
    return failed();
  }
}

export const REFERENCE_READS: {
  readonly 'reference.list': ReadRow<'reference.list'>;
  readonly 'reference.sign_read': ReadRow<'reference.sign_read'>;
} = {
  'reference.list': {
    identifiers: ['clientId'],
    parse: ({ clientId }) =>
      isUuid(clientId)
        ? { ok: true, operands: { clientId: clientId.toLowerCase() } }
        : { ok: false, refusal: invalid('clientId', 'Send the client identifier.') },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    disclosed: (answer) => ('references' in answer ? answer.clientId : undefined),
    serve: (tx, session, { clientId }) => serveReferenceList(tx, session, clientId),
  },
  'reference.sign_read': {
    identifiers: ['referenceId'],
    parse: ({ referenceId }) =>
      isUuid(referenceId)
        ? { ok: true, operands: { referenceId: referenceId.toLowerCase() } }
        : { ok: false, refusal: invalid('referenceId', 'Send the reference identifier.') },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    serve: (tx, session, { referenceId }) => signReferenceDownload(tx, session, referenceId),
  },
};

export async function referenceCountForReader(
  tx: TenantQuery,
  session: Session,
  clientId: string,
): Promise<number> {
  const reader = await referenceAccess(tx, session, 'read');
  if ('refused' in reader) return 0;
  if (!reader.allClients && !reader.clients.includes(clientId)) return 0;
  const denied =
    (await holdReferenceClient(tx, clientId, false)) ??
    (await referenceStillAllowed(tx, session, clientId, 'read'));
  return denied === undefined ? await countReferences(tx, clientId, reader) : 0;
}
