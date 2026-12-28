// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: An agent reaches no client's Docs folder (#2930): under a docs read and write delegation on a task with no client, its tree names no client folder, nothing under one, nor the client's name or id; a page in one is NOT_FOUND as a made-up page is; a write naming a client folder or a page in it is refused NOT_FOUND and writes nothing; a clientId is refused; the business's own Docs read and write as before.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// An agent reaches no client's Docs folder. Under a delegation carrying docs:read and docs:write
// on a task with no client, its tree names no client's folder, no folder or page under one, and
// neither the client's name nor its id; a page in one is NOT_FOUND as a made-up page is; a write
// naming a client's folder or a page in it is refused NOT_FOUND on that field and writes nothing;
// and naming a client in docs.create_folder is refused on clientId. The business's own folders
// and pages it reads and writes as before. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { grantTo } from './fixture.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { WHOLE } from './time-world.ts';
import { docsRowCount, idOf, mintDocsDelegation } from './docs-agent-support.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) {
  console.warn(
    'docs-client-folder-agent: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

const MARK = `orchard-${randomUUID().slice(0, 8)}`;
const CLIENT_NAME = `Orchard Dental ${MARK}`;

let world: AgentWorld;
let decider: Decider;
let taskId: string;
let credential: string;
let clientId: string;
let clientFolder: string;
let innerFolder: string;
let clientPage: string;
let innerPage: string;
let businessFolder: string;
let businessPage: string;

const person = async (body: Record<string, unknown>) =>
  await world.asPerson(decider, { ...body, operationId: randomUUID() });

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('dcf', `docs-client-folder-${randomUUID().slice(0, 8)}`);
  decider = await world.decider('decider');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, decider, 'write', WHOLE, false, 'docs');
    await grantTo(tx, decider, 'read', WHOLE, false, 'docs');
  });
  ({ taskId } = await world.pickUp(decider, 'the agent’s task'));
  ({ credential } = await mintDocsDelegation(world, decider, taskId, ['docs'], false, [
    'read',
    'write',
  ]));
  clientId = randomUUID();
  await world.db.admin.execute(
    `insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)`,
    [world.business, clientId, CLIENT_NAME, decider.actorId],
  );
  clientFolder = idOf(await person({ command: 'docs.create_folder', clientId }), 'folderId');
  innerFolder = idOf(
    await person({
      command: 'docs.create_folder',
      name: `Reports ${MARK}`,
      parentId: clientFolder,
    }),
    'folderId',
  );
  clientPage = idOf(
    await person({
      command: 'docs.create_page',
      folderId: clientFolder,
      title: `Brand voice ${MARK}`,
      body: `# Voice ${MARK}`,
    }),
    'pageId',
  );
  innerPage = idOf(
    await person({
      command: 'docs.create_page',
      folderId: innerFolder,
      title: `July report ${MARK}`,
      body: `# Report ${MARK}`,
    }),
    'pageId',
  );
  businessFolder = idOf(
    await person({ command: 'docs.create_folder', name: 'Handbook' }),
    'folderId',
  );
  businessPage = idOf(
    await person({
      command: 'docs.create_page',
      folderId: businessFolder,
      title: 'First week',
      body: '# Welcome',
    }),
    'pageId',
  );
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

const live = it.skipIf(serverUrl === undefined);

const asAgent = async (body: Record<string, unknown>) =>
  await world.asAgent({ ...body, taskId, operationId: randomUUID() }, credential);

const namesOf = (answer: CommandResult): readonly string[] =>
  isCommandRefusal(answer) ? answer.names : [];

live(
  "an agent's tree names no client's folder, nothing under it, and neither the client's name nor id",
  async () => {
    const tree = await asAgent({ command: 'docs.tree' });
    expect(codeOf(tree)).toBe('not-a-refusal');
    const detail = (tree as { detail?: { folders?: { id: string }[]; pages?: { id: string }[] } })
      .detail;
    expect(detail?.folders?.map((folder) => folder.id)).toContain(businessFolder);
    expect(detail?.pages?.map((page) => page.id)).toContain(businessPage);
    const text = JSON.stringify(tree);
    for (const hidden of [clientFolder, innerFolder, clientPage, innerPage, clientId, MARK]) {
      expect(text, hidden).not.toContain(hidden);
    }
  },
);

live(
  "a page in a client's folder, or under it, is NOT_FOUND to an agent, as a made-up page is",
  async () => {
    for (const pageId of [clientPage, innerPage, randomUUID()]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const answer = await asAgent({ command: 'docs.page', pageId });
      expect(codeOf(answer), pageId).toBe('NOT_FOUND');
      expect(JSON.stringify(answer), pageId).not.toContain(MARK);
    }
    const own = await asAgent({ command: 'docs.page', pageId: businessPage });
    expect(codeOf(own)).toBe('not-a-refusal');
  },
);

live(
  "an agent's write into a client's folder is refused NOT_FOUND on its field and writes nothing",
  async () => {
    const before = await docsRowCount(world);
    const cases = [
      [{ command: 'docs.create_folder', name: 'Notes', parentId: clientFolder }, 'parentId'],
      [{ command: 'docs.create_folder', name: 'Notes', parentId: innerFolder }, 'parentId'],
      [{ command: 'docs.create_page', folderId: clientFolder, title: 'N', body: 'n' }, 'folderId'],
      [
        { command: 'docs.update_page', pageId: clientPage, expectedVersion: 1, body: 'x' },
        'pageId',
      ],
      [{ command: 'docs.update_page', pageId: innerPage, expectedVersion: 1, body: 'x' }, 'pageId'],
      [
        {
          command: 'docs.update_page',
          pageId: businessPage,
          expectedVersion: 1,
          folderId: clientFolder,
        },
        'folderId',
      ],
    ] as const;
    for (const [body, field] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const answer = await asAgent(body);
      expect([codeOf(answer), namesOf(answer)], JSON.stringify(body)).toEqual([
        'NOT_FOUND',
        [field],
      ]);
    }
    expect(await docsRowCount(world)).toBe(before);
  },
);

live(
  'an agent naming a client in docs.create_folder is refused on clientId and writes nothing',
  async () => {
    const before = await docsRowCount(world);
    for (const body of [{ clientId }, { clientId, name: 'Notes' }]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const answer = await asAgent({ command: 'docs.create_folder', ...body });
      expect([codeOf(answer), namesOf(answer)], JSON.stringify(body)).toEqual([
        'COMMAND_BODY_INVALID',
        ['clientId'],
      ]);
    }
    expect(await docsRowCount(world)).toBe(before);
  },
);

live("an agent files and saves in the business's own folders as before", async () => {
  const filed = await asAgent({ command: 'docs.create_folder', name: 'Agent notes' });
  expect(codeOf(filed)).toBe('not-a-refusal');
  const page = await asAgent({
    command: 'docs.create_page',
    folderId: businessFolder,
    title: 'Agent page',
    body: 'b',
  });
  expect(codeOf(page)).toBe('not-a-refusal');
});
