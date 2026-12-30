// SPDX-License-Identifier: AGPL-3.0-only
//
// What the client pages' walk (`crm-walk-run.ts`) does without a page: a command as somebody, over
// the real route, and the client's own file. A private copy has no store for files, so the file
// goes through the real commands beside the store's stand-in and the scanner's own functions.

import { randomUUID } from 'node:crypto';
import { storedDigestOf } from '../../packages/core-records/src/review/storage.ts';
import type { CommandName } from '../../packages/core-wire/src/index.ts';
import { pathOf } from '../../packages/core-wire/src/surface.ts';
import type { Caller } from '../acceptance/cast.ts';
import { bearer, call, personPath } from '../acceptance/drive.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import type { World } from '../acceptance/world.ts';
import { beatScanner, landScan } from '../support/file-scans.ts';

/** The client's own file, as Casey sends it, writes about it and takes it away. */
export interface ClientFile {
  readonly id: string;
  readonly note: (words: string) => Promise<void>;
  readonly remove: () => Promise<void>;
}

export type Body = Readonly<Record<string, unknown>>;
export type Ask = (who: Caller, name: CommandName, body: Body) => Promise<Body>;

/** One command as `who`, over the real route; one that is refused stops the run. */
export const askerOf =
  (world: World): Ask =>
  async (who, name, body) => {
    const answer = await call(
      world.api,
      personPath('alpha', pathOf(name)),
      { operationId: randomUUID(), ...body },
      bearer(who.token),
    );
    if (answer.status !== 200) throw new Error(`${name} was refused: ${answer.code}`);
    return answer.body;
  };

export const detailOf = (body: Body): Body => (body['detail'] ?? {}) as Body;

const PDF = new TextEncoder().encode('%PDF-1.7\nA made-up reference\n%%EOF');

/** The bytes at the store's stand-in, the file finished, and the scanner's clean verdict. */
async function fileLanded(world: World, ask: Ask, casey: Caller, started: Body): Promise<string> {
  const referenceId = String(started['referenceId']);
  const parts = started['parts'] as readonly {
    readonly partNumber: number;
    readonly url: string;
  }[];
  for (const { partNumber, url } of parts) {
    const from = (partNumber - 1) * MEDIA_STORE.partBytes;
    const sent = MEDIA_STORE.send('PUT', url, PDF.subarray(from, from + MEDIA_STORE.partBytes));
    if (sent.status !== 200) throw new Error("the store's stand-in took no part of the file");
  }
  await ask(casey, 'reference.upload_complete', { referenceId });
  const [row] = await world.db.admin.execute<{ readonly object_key: string }>(
    'select object_key from public.client_references where id = $1',
    [referenceId],
  );
  const held = await MEDIA_STORE.head(row?.object_key ?? '');
  if ('absent' in held) throw new Error("the store's stand-in holds no such file");
  await landScan(world.db.admin, world.alpha, referenceId, 'clean', held.tag);
  return referenceId;
}

/** Casey's way to send a file to this client, its name holding this run's tag. */
export function sendsFile(
  world: World,
  ask: Ask,
  casey: Caller,
  at: { readonly clientId: string; readonly tag: string },
): () => Promise<ClientFile> {
  return async () => {
    // Uploads are open only while the scanner was seen lately, and this run may be minutes in.
    await beatScanner(world.db.admin);
    const started = await ask(casey, 'reference.upload_start', {
      clientId: at.clientId,
      originalName: `Shopfront ${at.tag}.pdf`,
      type: 'application/pdf',
      byteCount: PDF.length,
      digest: storedDigestOf(PDF),
    });
    const id = await fileLanded(world, ask, casey, detailOf(started));
    return {
      id,
      note: async (value) => {
        await ask(casey, 'reference.annotate', { referenceId: id, field: 'likes', value });
      },
      remove: async () => {
        await ask(casey, 'reference.remove', { referenceId: id });
      },
    };
  };
}
