// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A published voice pack is also an ordinary page in its client's Docs folder (#2934), a security
// proof: one page a pack, made in the publish's own transaction or no pack at all; an edit of it
// changes neither the pack nor what the client reads; it keeps its client by a key of its own the
// application can never change, and erasing the client's record takes it and every version of it
// from whatever folder it was moved to, and no other client's. All made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { connect, type BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import { VOICE_PACK_PARTS } from '../../packages/core-records/src/voice/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantManageAtClient } from './brand-voice-upgrade-world.ts';
import { eraseIn } from './client-voice-erasure-world.ts';
import {
  OK,
  grantDocs,
  handoffFingerprint,
  packBody,
  packCount,
  packsStored,
  publish,
  submittedClient,
  type Key,
  type SubmittedClient,
} from './questionnaire-pack-world.ts';

useClientsWorld();

const ownerToken = (key: Key): string =>
  key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;

interface StoredPage {
  readonly id: string;
  readonly folder: string;
  readonly title: string;
  readonly body: string;
  readonly version: number;
  readonly pack: string | null;
}

/** The pages that are `clientId`'s by their own key, read from the table itself. */
const pagesOf = async (clientId: string): Promise<readonly StoredPage[]> =>
  await harness.world.db.admin.execute<StoredPage>(
    `select id::text as id, folder_id::text as folder, title, body, version,
            voice_pack_id::text as pack
       from public.docs_pages where client_id = $1`,
    [clientId],
  );

/** How many pages and saved versions stand under `pageId`. */
const leftOf = async (pageId: string): Promise<number> => {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    `select ((select count(*) from public.docs_pages where id = $1)
           + (select count(*) from public.docs_page_versions where page_id = $1))::int as n`,
    [pageId],
  );
  return row?.n ?? -1;
};

const docs = async (
  name: 'create_folder' | 'create_page' | 'update_page',
  body: Readonly<Record<string, unknown>>,
  key: Key = 'alpha',
): Promise<Readonly<Record<string, unknown>>> => {
  const answer = await as(
    `/docs/${name}`,
    { operationId: randomUUID(), ...body },
    ownerToken(key),
    key,
  );
  expect(outcome(answer), `docs.${name}`).toEqual(OK);
  return answer.body['detail'] as Readonly<Record<string, unknown>>;
};

interface Published {
  readonly client: SubmittedClient;
  readonly text: string;
  readonly packId: string;
  readonly page: StoredPage;
}

/** A client whose first pack is published, and the page that came with it. */
async function published(name: string, key: Key = 'alpha'): Promise<Published> {
  const client = await submittedClient(name, key);
  const text = `CANARY-pack-page-${randomUUID().slice(0, 8)}`;
  const body = packBody(client.clientId, await handoffFingerprint(client.clientId, key), text);
  const answer = await publish(body, ownerToken(key), key);
  expect(outcome(answer), name).toEqual(OK);
  const detail = answer.body['detail'] as Readonly<Record<string, unknown>>;
  const pages = await pagesOf(client.clientId);
  expect(pages, name).toHaveLength(1);
  const [page] = pages;
  if (page === undefined) throw new Error('no page');
  expect(page.id).toBe(detail['pageId']);
  return { client, text, packId: String(detail['packId']), page };
}

const erase = async (clientId: string): Promise<void> => {
  const connection = connect(harness.world.db.appUrl, { source: 'erasure' });
  try {
    const { alpha } = harness.world;
    await connection.withBusiness(alpha as BusinessId, async (tx) => {
      await eraseIn(tx, alpha, clientId);
    });
  } finally {
    await connection.close();
  }
};

/** What the application gets for a statement of its own: done, or the database’s code. */
const attempt = async (statement: string, values: readonly unknown[]): Promise<string> =>
  await harness.world.db.app
    .withBusiness(harness.world.alpha, async (tx) => await tx.query(statement, [...values]))
    .then(
      () => 'done',
      (error: unknown) => String((error as { readonly code?: unknown }).code),
    );

describe.skipIf(serverUrl === undefined)('a voice pack’s page in Docs', () => {
  beforeAll(async () => {
    if (serverUrl === undefined) return;
    await grantManageAtClient(harness.world.bea, undefined, 'bravo');
    await grantDocs(harness.world.bea, 'bravo');
  });

  it('is filed in the client’s own folder, named by its round, a section for each part', async () => {
    const { client, text, packId, page } = await published('Page Filed');
    const folder = await docs('create_folder', { clientId: client.clientId });
    expect(folder).toMatchObject({ folderId: page.folder, created: false });
    expect(page).toMatchObject({ title: 'Brand voice pack, round 0', version: 1, pack: packId });
    expect(page.body.split('\n').filter((line) => line.startsWith('## '))).toEqual(
      VOICE_PACK_PARTS.map(({ title }) => `## ${title}`),
    );
    for (const { key } of VOICE_PACK_PARTS) expect(page.body, key).toContain(`${text} ${key}`);
    expect(await leftOf(page.id)).toBe(2);
  });

  it('an edit leaves the pack and what the client reads as they were, and no publish writes over it', async () => {
    const { client, page } = await published('Page Edited');
    const reading = async () =>
      (await as('/voice_pack/get', { clientId: client.clientId }, client.person.token)).body[
        'pack'
      ];
    const [packs, before] = [await packsStored(), await reading()];
    await docs('update_page', { pageId: page.id, expectedVersion: 1, body: 'Edited by the team' });
    expect(await packsStored()).toBe(packs);
    expect(await reading()).toEqual(before);
    const fingerprint = await handoffFingerprint(client.clientId);
    const again = await publish(packBody(client.clientId, fingerprint, 'Another pack'));
    expect(outcome(again)).toEqual({ status: 409, code: 'VOICE_PACK_ROUND_TAKEN' });
    expect(await pagesOf(client.clientId)).toEqual([
      { ...page, body: 'Edited by the team', version: 2 },
    ]);
  });

  it('a resend files no second page', async () => {
    const client = await submittedClient('Page Resent');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    const first = await publish(body);
    expect(outcome(first)).toEqual(OK);
    expect((await publish(body)).body['detail']).toEqual(first.body['detail']);
    expect(await pagesOf(client.clientId)).toHaveLength(1);
  });

  it('a publish that cannot make its page writes no pack, no page and no folder', async () => {
    const client = await submittedClient('Page Refused');
    const body = packBody(
      client.clientId,
      await handoffFingerprint(client.clientId),
      'CANARY-long',
    );
    const long = { ...(body.parts as Record<string, string>) };
    for (const key of ['guide', 'tone', 'pillars']) long[key] = 'CANARY-long '.repeat(8000);
    const tooLong = await publish({ ...body, parts: long });
    expect(outcome(tooLong)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(tooLong.body['names']).toEqual(['parts']);
    expect(tooLong.text).not.toContain('CANARY-long');

    await grantManageAtClient(tia, client.clientId);
    const noDocs = await publish({ ...body, operationId: randomUUID() }, tiaToken);
    expect(outcome(noDocs)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(await packCount(client.clientId)).toBe(0);
    expect(await pagesOf(client.clientId)).toEqual([]);
    const folders = await harness.world.db.admin.execute(
      'select id from public.docs_folders where client_id = $1',
      [client.clientId],
    );
    expect(folders).toEqual([]);

    await grantDocs(tia);
    const filed = await publish({ ...body, operationId: randomUUID() }, tiaToken);
    expect(outcome(filed)).toEqual(OK);
    expect(await pagesOf(client.clientId)).toHaveLength(1);
  });

  it('is read by a teammate with docs:read who may not read the answers, never by a client login or another business', async () => {
    const { client, text, page } = await published('Page Readers');
    const { mia } = harness.world;
    await grantDocs(mia, 'alpha', 'read');
    const teammate = await as('/docs/page', { pageId: page.id }, mia.token);
    expect(outcome(teammate)).toEqual(OK);
    expect(teammate.text).toContain(text);
    const pack = await as('/voice_pack/get', { clientId: client.clientId }, mia.token);
    expect(pack.status).toBeGreaterThanOrEqual(400);
    const own = await as('/docs/page', { pageId: page.id }, client.person.token);
    expect(outcome(own)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    await grantDocs(harness.world.bea, 'bravo', 'read');
    const { token } = harness.world.bea;
    const foreign = await as('/docs/page', { pageId: page.id }, token, 'bravo');
    const nothing = await as('/docs/page', { pageId: randomUUID() }, token, 'bravo');
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(nothing.text);
    for (const refused of [pack, own, foreign]) expect(refused.text).not.toContain(text);
  });

  it('goes with its client’s record, moved and edited or not, and no other page does', async () => {
    const erased = await published('Page Erased');
    const kept = await published('Page Not Erased');
    const bravos = await published('Page Bravo Not Erased', 'bravo');
    const { folderId } = await docs('create_folder', { name: `Handbook ${randomUUID()}` });
    const plain = await docs('create_page', { folderId, title: 'Plain', body: 'Kept' });
    await docs('update_page', {
      pageId: erased.page.id,
      expectedVersion: 1,
      folderId,
      body: 'Moved and edited',
    });
    expect(await leftOf(erased.page.id)).toBe(3);
    await erase(erased.client.clientId);
    expect(await leftOf(erased.page.id)).toBe(0);
    for (const pageId of [kept.page.id, bravos.page.id, String(plain['pageId'])])
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      expect(await leftOf(pageId)).toBe(2);
  });

  it('keeps its client: the application can neither change nor drop the key, nor name another client’s pack', async () => {
    const one = await published('Page Key One');
    const other = await published('Page Key Other');
    const empty = async (column: string): Promise<string> =>
      await attempt(`update public.docs_pages set ${column} = null where id = $1`, [one.page.id]);
    expect(await empty('client_id')).toBe('42501');
    expect(await empty('voice_pack_id')).toBe('42501');
    const insert = `insert into public.docs_pages
         (business_id, id, folder_id, title, body, version, created_by_actor_id,
          updated_by_actor_id, client_id, voice_pack_id)
       select business_id, gen_random_uuid(), folder_id, title, body, 1, created_by_actor_id,
              updated_by_actor_id, $2::uuid, $3::uuid
         from public.docs_pages where id = $1`;
    const { clientId } = one.client;
    expect(await attempt(insert, [one.page.id, clientId, other.packId])).toBe('23503');
    expect(await attempt(insert, [one.page.id, clientId, null])).toBe('23514');
    expect(await attempt(insert, [one.page.id, clientId, one.packId])).toBe('23505');
  });
});
