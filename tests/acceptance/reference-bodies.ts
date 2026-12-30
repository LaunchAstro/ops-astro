// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import type { Caller } from './cast.ts';
import type { World } from './world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { landScan, type Refusal } from '../support/file-scans.ts';
import type { BodyContext, Prepared } from './role-case-bodies.ts';
import { madeClient } from './role-case-access-bodies.ts';
import { MEDIA_STORE } from './media-envelope.ts';

const BYTES = new TextEncoder().encode('%PDF-1.7\nA made-up reference\n%%EOF');
export const REFERENCE_UPLOAD: Readonly<{
  originalName: string;
  type: string;
  byteCount: number;
  digest: string;
}> = {
  originalName: 'Made-up reference.pdf',
  type: 'application/pdf',
  byteCount: BYTES.length,
  digest: storedDigestOf(BYTES),
};

export function referenceImportBody(clientId: string): Readonly<Record<string, unknown>> {
  return {
    phase: 'prepare',
    clientId,
    apply: true,
    files: [
      {
        voiceReferenceId: randomUUID(),
        clientId,
        ...REFERENCE_UPLOAD,
        uploadedAt: '2026-01-01T00:00:00Z',
        kind: 'writing',
        direction: 'keep',
        currentFit: 'current',
        likes: '',
        dislikes: '',
        desiredChanges: '',
      },
    ],
  };
}

export const REFERENCE_NAMES: ReadonlySet<string> = new Set([
  'reference.import',
  'reference.upload_start',
  'reference.upload_parts',
  'reference.upload_complete',
  'reference.annotate',
  'reference.list',
  'reference.sign_read',
  'reference.remove',
]);

/** Only the setup maker gains this grant; the external caller retains its read share alone. */
export async function grantReferenceMaker(
  world: Pick<World, 'db' | 'alpha' | 'ada'>,
): Promise<void> {
  await world.db.app.withBusiness(world.alpha, (tx) =>
    grantTo(tx, world.ada as Member, 'write', undefined, false, 'questionnaire'),
  );
}

/**
 * The scanner's verdict on a waiting reference, through its own functions and with the tag of what
 * the stand-in store holds, so a clean one can be downloaded as the product downloads it.
 */
export async function scanReference(
  admin: Pick<AdminConnection, 'execute'>,
  referenceId: string,
  verdict: 'clean' | Refusal = 'clean',
): Promise<void> {
  const [row] = await admin.execute<{ business_id: string; object_key: string }>(
    'select business_id, object_key from public.client_references where id = $1',
    [referenceId],
  );
  if (row === undefined) throw new Error(`reference fixture: no reference ${referenceId}`);
  const found = await MEDIA_STORE.head(row.object_key);
  if ('absent' in found) throw new Error('reference fixture: the store holds no such object');
  await landScan(admin, row.business_id, referenceId, verdict, found.tag);
}

/** A started reference; with `send`, its bytes are all at the store, so completing it is next. */
export async function uploadedReference(
  context: Pick<BodyContext, 'asPerson'>,
  clientId: string,
  send = true,
): Promise<string> {
  const started = await context.asPerson('reference.upload_start', {
    clientId,
    ...REFERENCE_UPLOAD,
  });
  if (started.code !== 'ok') throw new Error(`reference fixture start refused ${started.code}`);
  const detail = started.body['detail'] as Record<string, unknown>;
  for (const part of send
    ? (detail['parts'] as readonly { url: string; partNumber: number }[])
    : []) {
    const from = (part.partNumber - 1) * MEDIA_STORE.partBytes;
    MEDIA_STORE.send('PUT', part.url, BYTES.subarray(from, from + MEDIA_STORE.partBytes));
  }
  return String(detail['referenceId']);
}

export async function referencePositiveBody(
  name: CommandName,
  context: BodyContext,
): Promise<Prepared> {
  const clientId = await madeClient(context);
  if (name === 'reference.import') return { body: referenceImportBody(clientId) };
  if (name === 'reference.list') return { body: { clientId } };
  if (name === 'reference.upload_start') return { body: { clientId, ...REFERENCE_UPLOAD } };
  const completes = name === 'reference.upload_complete' || name === 'reference.sign_read';
  const referenceId = await uploadedReference(context, clientId, completes);
  if (completes) {
    const completed = await context.asPerson('reference.upload_complete', { referenceId });
    if (completed.code !== 'ok')
      throw new Error(`reference fixture complete refused ${completed.code}`);
    await context.scanReference?.(referenceId);
  }
  return {
    body:
      name === 'reference.annotate'
        ? { referenceId, field: 'likes', value: 'The tone' }
        : { referenceId },
  };
}

/** A pending reference of `business`, as its application makes one: the owner may insert none (#4004). */
export async function seedForeignReference(
  admin: Pick<AdminConnection, 'transaction'>,
  business: string,
  clientId: string,
  by: Pick<Caller, 'actorId' | 'personId'>,
): Promise<string> {
  const id = randomUUID();
  const objectId = randomUUID();
  await admin.transaction(async (execute) => {
    await execute(`select set_config('app.business_id', $1, true)`, [business]);
    await execute('set local role ops_astro_app');
    await execute(
      `insert into public.client_references
      (business_id,id,client_id,uploaded_by_person_id,uploaded_by_actor_id,original_name,
        declared_type,declared_bytes,declared_digest,object_id,object_key,part_bytes)
      values ($1,$2,$3,$4,$5,'Made-up reference.pdf','application/pdf',$6,$7,$8,$9,64)`,
      [
        business,
        id,
        clientId,
        by.personId,
        by.actorId,
        BYTES.length,
        REFERENCE_UPLOAD.digest,
        objectId,
        [business, clientId, id, objectId].join('/'),
      ],
    );
  });
  return id;
}
