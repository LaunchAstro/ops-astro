// SPDX-License-Identifier: AGPL-3.0-only
import {
  countReferences,
  holdReadableReference,
  holdReferenceClient,
  listReferences,
  isUuid,
  noteStoredFileChanged,
  referenceMissing,
  refuseCommand,
  uploadsState,
  type ObjectTransfers,
  type ReadableReference,
  type Session,
  type TenantQuery,
  type CommandRefusal,
} from '../../../core-records/src/index.ts';
import { deploymentReferenceStore } from '../commands/context.ts';
import { invalid } from '../commands/operands.ts';
import { storeOff } from '../commands/reference-authority.ts';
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
  const removing = await mayRemove(tx, session, clientId);
  return {
    ok: true,
    clientId,
    uploads: deploymentReferenceStore(tx.businessId) === undefined ? 'off' : await uploadsState(tx),
    references: await listReferences(tx, clientId, reader, removing),
  };
}

async function mayRemove(tx: TenantQuery, session: Session, clientId: string): Promise<boolean> {
  const remover = await referenceAccess(tx, session, 'manage');
  return !('refused' in remover) && (remover.allClients || remover.clients.includes(clientId));
}

/** Whether this reader's own list shows the file, whatever state it is in (`listReferences`). */
async function shownInList(
  tx: TenantQuery,
  session: Session,
  row: ReadableReference,
): Promise<boolean> {
  return (
    row.status === 'ready' ||
    row.uploaded_by_person_id === session.personId ||
    (row.status === 'removing' && (await mayRemove(tx, session, row.client_id)))
  );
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
  // A file the reader's list withholds is answered as one that does not exist (#3312). A hand-over
  // asks as `manage`, for files it listed as ready itself, and has to hear that one no longer is.
  if (action === 'read' && !(await shownInList(tx, session, row))) return referenceMissing();
  if (
    row.status !== 'ready' ||
    row.scan_engine === null ||
    row.scanned_at === null ||
    row.seen_tag === null
  )
    return refuseCommand(
      'REFERENCE_NOT_READY',
      [],
      ['Finish the upload and its scan before downloading.'],
    );
  const store = deploymentReferenceStore(tx.businessId);
  if (store === undefined) return storeOff();
  let signed: Awaited<ReturnType<typeof signCheckedRead>>;
  try {
    signed = await signCheckedRead(store, row.object_key, row.seen_tag);
  } catch {
    return failed();
  }
  // Outside the store's own faults, so a mark that cannot be written is never taken for one.
  if (signed === 'changed') {
    await noteStoredFileChanged(tx, referenceId);
    return refuseCommand(
      'REFERENCE_NOT_READY',
      [],
      ['This file cannot be opened now. The operator has been told.'],
    );
  }
  return signed === 'failed'
    ? failed()
    : { ok: true, referenceId, url: signed.url, method: 'GET', expiresAt: signed.expiresAt };
}

/**
 * A link to exactly the object that was scanned, for a minute and as an attachment. The tag is the
 * scan row's and is never left out: a link without it would hand over whatever lies there now.
 */
async function signCheckedRead(
  store: ObjectTransfers,
  objectKey: string,
  seenTag: string,
): Promise<{ readonly url: string; readonly expiresAt: string } | 'changed' | 'failed'> {
  const signed = await store.signRead(objectKey, 60, undefined, 'attachment', seenTag);
  if ('refused' in signed) return signed.refused === 'OBJECT_CHANGED' ? 'changed' : 'failed';
  if (signed.method !== 'GET') return 'failed';
  const url = new URL(signed.url);
  const life = Number(url.searchParams.get('X-Amz-Expires'));
  const sound =
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.searchParams.get('response-content-disposition') === 'attachment' &&
    Number.isInteger(life) &&
    life >= 1 &&
    life <= 60 &&
    url.searchParams.has('X-Amz-Signature');
  return sound ? { url: signed.url, expiresAt: signed.expiresAt } : 'failed';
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
