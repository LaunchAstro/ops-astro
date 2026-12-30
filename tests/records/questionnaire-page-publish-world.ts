// SPDX-License-Identifier: AGPL-3.0-only
//
// What the proofs of a voice pack's published page (#4234) stand on: a made-up client with a pack,
// its Docs page, an edit of that page and its publish.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { bearer, call, personPath, type Answer, type World } from '../acceptance/world.ts';
import { as, harness, outcome } from '../authority/c32-clients-world.ts';
import { OK } from './questionnaire-pack-world.ts';
import { packedClient, type PackedClient } from './questionnaire-review-world.ts';

export const conflict = (code: string): { readonly status: number; readonly code: string } => ({
  status: 409,
  code,
});

export interface Paged extends PackedClient {
  readonly pageId: string;
}

/** The page of a client's pack, by the pack. */
export async function pageOf(packId: string): Promise<string> {
  const [row] = await harness.world.db.admin.execute<{ readonly id: string }>(
    'select id::text as id from public.docs_pages where voice_pack_id = $1',
    [packId],
  );
  return String(row?.id);
}

export const paged = async (name: string, key?: 'alpha' | 'bravo'): Promise<Paged> => {
  const client = await packedClient(name, key);
  return { ...client, pageId: await pageOf(client.packId) };
};

export const bodyOf = async (pageId: string): Promise<string> => {
  const read = await as('/docs/page', { pageId });
  return String((read.body['document'] as Readonly<Record<string, unknown>>)['body']);
};

/** The page saved by the owner on `version`, `from` made `to` in its text. */
export async function edit(
  pageId: string,
  version: number,
  from: string,
  to: string,
): Promise<void> {
  const body = (await bodyOf(pageId)).replace(from, to);
  const saved = await as('/docs/update_page', {
    operationId: randomUUID(),
    pageId,
    expectedVersion: version,
    body,
  });
  expect(outcome(saved)).toEqual(OK);
}

/** The latest pack of the client a page is of, as the preview names it; any id for no such page. */
async function besideOf(pageId: string): Promise<string> {
  const [row] = await harness.world.db.admin.execute<{ readonly id: string }>(
    `select k.id::text as id from public.brand_voice_packs k
       join public.docs_pages p on p.client_id = k.client_id
      where p.id = $1 order by k.published_at desc, k.id desc limit 1`,
    [pageId],
  );
  return row?.id ?? randomUUID();
}

/** The page published by the owner unless named, beside its client's latest pack unless named. */
export const publishPage = async (
  pageId: string,
  expectedVersion = 2,
  {
    token = harness.world.ada.token,
    packId,
    api = harness.world.api,
  }: { readonly token?: string; readonly packId?: string; readonly api?: World['api'] } = {},
): Promise<Answer> =>
  await call(
    api,
    personPath('alpha', '/voice_pack/publish_page'),
    {
      operationId: randomUUID(),
      pageId,
      expectedVersion,
      packId: packId ?? (await besideOf(pageId)),
    },
    bearer(token),
  );

export const preview = async (pageId: string, token?: string): Promise<Answer> =>
  await as('/voice_pack/page', { pageId }, token);

export const packOf = async ({
  clientId,
  person,
}: PackedClient): Promise<Record<string, unknown>> =>
  (await as('/voice_pack/get', { clientId }, person.token)).body['pack'] as Record<string, unknown>;

export const GUIDE = 'A made-up pack guide';
