// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A Docs folder for each client (#2930): docs.create_folder with a clientId makes the client's folder once and reuses it after, one per client even when two first opens race; its pages show in docs.tree under the client by name; the business's own folders answer as before; a client's folder is neither renamed nor moved; a client of another business or a made-up one is NOT_FOUND and writes nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A Docs folder for each client, over the real application: `docs.create_folder` with a
// `clientId` makes the client's folder the first time and answers the same folder after, two
// clients never share one, and two first opens at once leave one. Pages filed in it show in
// `docs.tree` under the client, by the client's name. The business's own folders answer as they
// did, a folder of the client's name beside it included. A client of another business is not
// found and writes nothing. Every name is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { tokenFor } from '../acceptance/cast.ts';
import { serverUrl, type Answer } from '../acceptance/world.ts';
import {
  as,
  createClient,
  detailOf,
  harness,
  member,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { enrol, grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';

useClientsWorld();

let readerToken: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  const { world } = harness;
  const reader = await enrol(world.db.app, world.alpha, 'docs-reader');
  readerToken = await tokenFor(reader.presented.subject);
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await grantTo(tx, member(world.ada), 'write', WHOLE_BUSINESS, false, 'docs');
    await grantTo(tx, member(world.ada), 'read', WHOLE_BUSINESS, false, 'docs');
    await grantTo(tx, reader, 'read', WHOLE_BUSINESS, false, 'docs');
  });
}, 120_000);

const send = async (path: string, body: Record<string, unknown>, token?: string) =>
  await as(path, { operationId: randomUUID(), ...body }, token);

const openFolder = async (clientId: string, token?: string) =>
  await send('/docs/create_folder', { clientId }, token);

const folderOf = (answer: Answer): string => {
  expect(answer.code, JSON.stringify(answer.body)).toBe('ok');
  return String(detailOf(answer)['folderId']);
};

interface TreeOnWire {
  readonly folders: readonly Record<string, unknown>[];
  readonly pages: readonly Record<string, unknown>[];
}

async function tree(token?: string): Promise<TreeOnWire> {
  const answer = await as('/docs/tree', {}, token);
  expect(answer.code, JSON.stringify(answer.body)).toBe('ok');
  return answer.body as unknown as TreeOnWire;
}

/** Every Docs folder of the business: a refusal leaves it unchanged. */
const folderRows = async (businessId: string) =>
  await harness.world.db.admin.execute<{ readonly id: string; readonly client_id: string | null }>(
    `select id::text as id, client_id::text as client_id from public.docs_folders
      where business_id = $1 order by id`,
    [businessId],
  );

const made = (prefix: string): string => `${prefix} ${randomUUID().slice(0, 6)}`;

describe.skipIf(serverUrl === undefined)("a client's Docs folder", () => {
  it("the first open makes the client's folder, a second open reuses it, and two clients never share one", async () => {
    const first = await createClient(made('Harbour Dental'));
    const second = await createClient(made('Ridge Bakery'));
    const opened = await openFolder(first);
    const folderId = folderOf(opened);
    expect(detailOf(opened)['created']).toBe(true);
    const again = await openFolder(first);
    expect(folderOf(again)).toBe(folderId);
    expect(detailOf(again)['created']).toBe(false);
    const other = folderOf(await openFolder(second));
    expect(other).not.toBe(folderId);
    const rows = await folderRows(harness.world.alpha);
    expect(rows.filter((row) => row.client_id === first)).toEqual([
      { id: folderId, client_id: first },
    ]);
    expect(rows.filter((row) => row.client_id === second)).toEqual([
      { id: other, client_id: second },
    ]);
  });

  it('two first opens at once leave one folder, and both answer it', async () => {
    const clientId = await createClient(made('Coastline Physio'));
    const both = await Promise.all([openFolder(clientId), openFolder(clientId)]);
    const ids = both.map((answer) => folderOf(answer));
    expect(ids[0]).toBe(ids[1]);
    expect(both.map((answer) => detailOf(answer)['created']).toSorted()).toEqual([false, true]);
    const rows = await folderRows(harness.world.alpha);
    expect(rows.filter((row) => row.client_id === clientId)).toHaveLength(1);
  });

  it("pages filed in a client's folder show in the tree under that client, by the client's name", async () => {
    const name = made('Meadow Vets');
    const clientId = await createClient(name);
    const folderId = folderOf(await openFolder(clientId));
    const page = await send('/docs/create_page', {
      folderId,
      title: 'Brand voice',
      body: '# Brand voice\n\n## Tone\n\nWarm and plain.',
    });
    expect(page.code).toBe('ok');
    const pageId = String(detailOf(page)['pageId']);
    const sub = folderOf(
      await send('/docs/create_folder', { name: 'Reports', parentId: folderId }),
    );
    const read = await tree();
    expect(read.folders).toContainEqual({ id: folderId, name, parentId: null, clientId });
    expect(read.folders).toContainEqual({ id: sub, name: 'Reports', parentId: folderId });
    expect(read.pages).toContainEqual({
      id: pageId,
      folderId,
      title: 'Brand voice',
      version: 1,
    });
    // A teammate who may only read sees the client's folder the writer made.
    expect((await tree(readerToken)).folders).toContainEqual({
      id: folderId,
      name,
      parentId: null,
      clientId,
    });
  });

  it("the business's own folders answer as before, one of the client's name beside it included", async () => {
    const name = made('Summit Legal');
    const before = folderOf(await send('/docs/create_folder', { name }));
    const clientId = await createClient(name);
    const clientFolder = folderOf(await openFolder(clientId));
    const after = await send('/docs/create_folder', { name: `${name} notes` });
    expect(after.code).toBe('ok');
    expect((await send('/docs/create_folder', { name: name.toUpperCase() })).code).toBe(
      'UNIQUE_VALUE_TAKEN',
    );
    const page = await send('/docs/create_page', {
      folderId: before,
      title: 'Handbook',
      body: '# Hi',
    });
    const pageId = String(detailOf(page)['pageId']);
    const saved = await send('/docs/update_page', {
      pageId,
      expectedVersion: 1,
      body: '# Hello',
      folderId: clientFolder,
    });
    expect(saved.code).toBe('ok');
    const own = (await tree()).folders.find((folder) => folder['id'] === before);
    expect(own).toStrictEqual({ id: before, name, parentId: null });
  });

  it("a client's folder is neither renamed nor moved; a folder inside it is", async () => {
    const clientId = await createClient(made('Lakeside Florist'));
    const folderId = folderOf(await openFolder(clientId));
    const top = folderOf(await send('/docs/create_folder', { name: made('Archive') }));
    const before = await folderRows(harness.world.alpha);
    const rename = await send('/docs/rename_folder', { folderId, name: 'Something else' });
    expect([rename.code, rename.body['names']]).toEqual(['FIELD_VALUE_INVALID', ['folderId']]);
    const move = await send('/docs/move_folder', { folderId, parentId: top });
    expect([move.code, move.body['names']]).toEqual(['FIELD_VALUE_INVALID', ['folderId']]);
    expect(await folderRows(harness.world.alpha)).toEqual(before);
    const inner = folderOf(
      await send('/docs/create_folder', { name: 'Drafts', parentId: folderId }),
    );
    expect((await send('/docs/move_folder', { folderId: inner, parentId: top })).code).toBe('ok');
  });

  it('a client of another business, a made-up client, a name or parent beside it, and a reader without docs:write are refused and write nothing', async () => {
    const { world } = harness;
    const foreign = randomUUID();
    await world.db.admin.execute(
      `insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)`,
      [world.bravo, foreign, made('Bravo Client'), member(world.bea).actorId],
    );
    const ownClient = await createClient(made('Willow Cafe'));
    const alphaBefore = await folderRows(world.alpha);
    const bravoBefore = await folderRows(world.bravo);
    for (const clientId of [foreign, randomUUID()]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await openFolder(clientId);
      expect([refused.code, refused.body['names']], clientId).toEqual(['NOT_FOUND', ['clientId']]);
      expect(JSON.stringify(refused.body)).not.toContain('Bravo Client');
    }
    for (const [extra, field] of [
      [{ name: 'Mine' }, 'name'],
      [{ parentId: randomUUID() }, 'parentId'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send('/docs/create_folder', { clientId: ownClient, ...extra });
      expect([refused.code, refused.body['names']], field).toEqual([
        'COMMAND_BODY_INVALID',
        [field],
      ]);
    }
    expect((await openFolder(ownClient, readerToken)).code).toBe('SCOPE_NOT_GRANTED');
    expect(await folderRows(world.alpha)).toEqual(alphaBefore);
    expect(await folderRows(world.bravo)).toEqual(bravoBefore);
  });
});
