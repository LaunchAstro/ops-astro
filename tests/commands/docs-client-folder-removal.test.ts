// SPDX-License-Identifier: AGPL-3.0-only
//
// A client removed by hand on the owner's connection (an erasure request, for one) takes its Docs
// folder with it: the folder, every folder under it, their pages and every saved version of those
// pages go in the same statement, and every other Docs row stays as it was. A client removed while
// a person opens its folder answers that person NOT_FOUND and leaves no folder. Every name is
// made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { grantTo } from './fixture.ts';
import { heldAt } from './held-statement.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { WHOLE } from './time-world.ts';
import { idOf } from './docs-agent-support.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) {
  console.warn(
    'docs-client-folder-removal: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

let world: AgentWorld;
let decider: Decider;

/** The open's own read of the client, before it writes. */
const CLIENT_STATEMENT = 'select id from public.clients';

const person = async (body: Record<string, unknown>) =>
  await world.asPerson(decider, { ...body, operationId: randomUUID() });
const folderOf = async (body: Record<string, unknown>) =>
  idOf(await person({ command: 'docs.create_folder', ...body }), 'folderId');
/** A page filed in `folderId`, then saved once more, so it holds two versions. */
const pageIn = async (folderId: string) => {
  const pageId = idOf(
    await person({ command: 'docs.create_page', folderId, title: 'Notes', body: 'First' }),
    'pageId',
  );
  const saved = await person({
    command: 'docs.update_page',
    pageId,
    expectedVersion: 1,
    body: 'Second',
  });
  expect(codeOf(saved)).toBe('not-a-refusal');
  return pageId;
};

/** A client of the business, made on the owner's connection. */
const clientNamed = async (name: string) => {
  const clientId = randomUUID();
  await world.db.admin.execute(
    'insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)',
    [world.business, clientId, name, decider.actorId],
  );
  return clientId;
};

/** The client's removal by hand, in one transaction on the owner's connection. */
const remove = async (clientId: string) =>
  await world.db.admin.transaction(
    async (execute) =>
      await execute<{ readonly id: string }>(
        'delete from public.clients where business_id = $1 and id = $2 returning id::text as id',
        [world.business, clientId],
      ),
  );

/** Every Docs row of the business, as text, each table's in order. */
const docsRows = async () =>
  await world.db.admin.execute<{
    readonly kind: string;
    readonly id: string;
    readonly row: string;
  }>(
    `select 'folder' as kind, f.id::text as id, f::text as row
       from public.docs_folders f where f.business_id = $1
     union all
     select 'page', p.id::text, p::text from public.docs_pages p where p.business_id = $1
     union all
     select 'version', v.page_id::text, v::text from public.docs_page_versions v
      where v.business_id = $1
     order by 1, 2, 3`,
    [world.business],
  );

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('dcd', `docs-client-removal-${randomUUID().slice(0, 8)}`);
  decider = await world.decider('decider');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, decider, 'write', WHOLE, false, 'docs');
    await grantTo(tx, decider, 'read', WHOLE, false, 'docs');
  });
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

it.skipIf(serverUrl === undefined)(
  'removing a client takes its Docs folder, the folders under it, their pages and versions, and nothing else',
  async () => {
    const kept = await folderOf({ name: `Handbook ${randomUUID().slice(0, 6)}` });
    await pageIn(kept);
    const keptClient = await clientNamed('Saltbush Joinery');
    await pageIn(await folderOf({ clientId: keptClient }));
    const clientId = await clientNamed('Wattle Optometry');
    const clientFolder = await folderOf({ clientId });
    const under = await folderOf({ name: 'Fit-out', parentId: clientFolder });
    const gone = new Set([clientFolder, under, await pageIn(clientFolder), await pageIn(under)]);
    const before = await docsRows();
    expect(before.filter((row) => gone.has(row.id))).toHaveLength(2 + 2 + 4);

    expect(await remove(clientId)).toEqual([{ id: clientId }]);

    const after = await docsRows();
    expect(after.filter((row) => gone.has(row.id))).toEqual([]);
    expect(after).toEqual(before.filter((row) => !gone.has(row.id)));
  },
);

it.skipIf(serverUrl === undefined)(
  'a client removed while a person opens its folder answers NOT_FOUND and leaves no folder',
  async () => {
    const clientId = await clientNamed('Banksia Vets');
    const opened = await heldAt(
      world.db.appUrl,
      CLIENT_STATEMENT,
      async (database) =>
        await executeCommand(database, world.business, decider.presented, 'api', {
          command: 'docs.create_folder',
          clientId,
          operationId: randomUUID(),
        } as never),
      async () => {
        expect(await remove(clientId)).toEqual([{ id: clientId }]);
      },
    );
    expect(codeOf(opened)).toBe('NOT_FOUND');
    const left = await world.db.admin.execute(
      'select id from public.docs_folders where business_id = $1 and client_id = $2',
      [world.business, clientId],
    );
    expect(left).toEqual([]);
  },
);
