// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: An agent's standing credential writes Docs as its person (#2930): a folder, a page and a save in the business's own Docs apply as before, while opening a client's folder is COMMAND_BODY_INVALID and filing into one, or moving a page out of one, is NOT_FOUND, with nothing written.
//
// An agent's standing credential (API-2) writes Docs as its person, within the keys it carries,
// as it did before client folders (#2930): a folder, a page and a save in the business's own Docs
// apply. Like an agent's, its write never reaches into a client's folder: it cannot open one
// (COMMAND_BODY_INVALID), file a page or a folder into one, or move a page out of one (NOT_FOUND on
// that field), and nothing is written. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { executeCredentialCommand } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { grantTo } from './fixture.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { WHOLE } from './time-world.ts';
import { idOf } from './docs-agent-support.ts';

const live = it.skipIf(databaseUrlFromEnvironment() === undefined);

let world: AgentWorld;
let decider: Decider;
let credential: string;
let clientId: string;
let clientFolder: string;

const person = async (body: Record<string, unknown>) =>
  await world.asPerson(decider, { ...body, operationId: randomUUID() });

const byCredential = async (body: Record<string, unknown>) =>
  await executeCredentialCommand(world.db.app, world.business, { credential, now: new Date() }, {
    ...body,
    operationId: randomUUID(),
  } as never);

/** The business's Docs as stored: folders and pages, by id. */
const stored = async () =>
  await world.db.admin.execute<{ id: string; folder: string | null }>(
    `select id::text as id, null as folder from public.docs_folders where business_id = $1
     union all
     select id::text, folder_id::text from public.docs_pages where business_id = $1
     order by id`,
    [world.business],
  );

beforeAll(async () => {
  if (databaseUrlFromEnvironment() === undefined) return;
  world = await agentWorld('dcc', `docs-client-credential-${randomUUID().slice(0, 8)}`);
  decider = await world.decider('decider');
  await world.db.app.withBusiness(world.business, async (tx) => {
    for (const [collection, action] of [
      ['docs', 'read'],
      ['docs', 'write'],
      ['credential', 'write'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time on one transaction
      await grantTo(tx, decider, action, WHOLE, false, collection);
    }
  });
  const issued = await person({
    command: 'credential.issue',
    scope: [
      { collection: 'docs', action: 'read' },
      { collection: 'docs', action: 'write' },
    ],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    purpose: 'File notes for the person',
  });
  if (isCommandRefusal(issued)) throw new Error(`credential.issue refused ${issued.code}`);
  credential = String(issued.detail['credential']);
  clientId = randomUUID();
  await world.db.admin.execute(
    `insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)`,
    [world.business, clientId, 'Juniper Physio', decider.actorId],
  );
  clientFolder = idOf(await person({ command: 'docs.create_folder', clientId }), 'folderId');
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

live("a standing credential still writes the business's own Docs", async () => {
  const folderId = idOf(
    (await byCredential({ command: 'docs.create_folder', name: 'Credential handbook' })) as never,
    'folderId',
  );
  const pageId = idOf(
    (await byCredential({
      command: 'docs.create_page',
      folderId,
      title: 'Notes',
      body: 'First',
    })) as never,
    'pageId',
  );
  const saved = await byCredential({
    command: 'docs.update_page',
    pageId,
    expectedVersion: 1,
    body: 'Second',
  });
  expect(codeOf(saved as never)).toBe('not-a-refusal');
  expect(await stored()).toContainEqual({ id: pageId, folder: folderId });
});

live("a standing credential cannot open a client's Docs folder", async () => {
  const before = await stored();
  const answer = await byCredential({ command: 'docs.create_folder', clientId });
  expect(codeOf(answer as never)).toBe('COMMAND_BODY_INVALID');
  expect(await stored()).toEqual(before);
});

live("a standing credential cannot file a page or a folder into a client's folder", async () => {
  const before = await stored();
  const page = await byCredential({
    command: 'docs.create_page',
    folderId: clientFolder,
    title: 'Notes',
    body: 'Filed by a credential',
  });
  expect(codeOf(page as never)).toBe('NOT_FOUND');
  const folder = await byCredential({
    command: 'docs.create_folder',
    name: 'Filed by a credential',
    parentId: clientFolder,
  });
  expect(codeOf(folder as never)).toBe('NOT_FOUND');
  expect(await stored()).toEqual(before);
});

live("a standing credential cannot move a page out of a client's folder", async () => {
  const pageId = idOf(
    await person({
      command: 'docs.create_page',
      folderId: clientFolder,
      title: 'Plan',
      body: 'Kept',
    }),
    'pageId',
  );
  const business = idOf(
    await person({ command: 'docs.create_folder', name: 'Handbook' }),
    'folderId',
  );
  const before = await stored();
  const answer = await byCredential({
    command: 'docs.update_page',
    pageId,
    expectedVersion: 1,
    folderId: business,
  });
  expect(codeOf(answer as never)).toBe('NOT_FOUND');
  expect(await stored()).toEqual(before);
});
