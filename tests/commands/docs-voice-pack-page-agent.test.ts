// SPDX-License-Identifier: AGPL-3.0-only
//
// No agent reaches a voice pack's page (#2934), also where a person moved it out of its client's
// folder: the page is its client's by a key of its own. An agent's tree leaves it out, its read and
// its writes answer as for a made-up page, and a standing credential's write does too. A page in
// the same folder that is no client's is read and written as before. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { executeCredentialCommand } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { idOf, mintDocsDelegation } from './docs-agent-support.ts';
import { grantTo } from './fixture.ts';
import { WHOLE } from './time-world.ts';

const live = it.skipIf(databaseUrlFromEnvironment() === undefined);
const MARK = `orchard-${randomUUID().slice(0, 8)}`;

let world: AgentWorld;
let decider: Decider;
let taskId: string;
let delegated: string;
let credential: string;
let clientId: string;
let folderId: string;
let packPage: string;
let plainPage: string;

const person = async (body: Record<string, unknown>) =>
  await world.asPerson(decider, { ...body, operationId: randomUUID() });
const asAgent = async (body: Record<string, unknown>) =>
  await world.asAgent({ ...body, taskId, operationId: randomUUID() }, delegated);
const byCredential = async (body: Record<string, unknown>) =>
  await executeCredentialCommand(world.db.app, world.business, { credential, now: new Date() }, {
    ...body,
    operationId: randomUUID(),
  } as never);
const stored = async (pageId: string) =>
  await world.db.admin.execute('select * from public.docs_pages where id = $1', [pageId]);

beforeAll(async () => {
  if (databaseUrlFromEnvironment() === undefined) return;
  world = await agentWorld('dvp', `docs-voice-pack-${randomUUID().slice(0, 8)}`);
  decider = await world.decider('decider');
  await world.db.app.withBusiness(world.business, async (tx) => {
    for (const [collection, action] of [
      ['docs', 'read'],
      ['docs', 'write'],
      ['credential', 'write'],
    ] as const)
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time on one transaction
      await grantTo(tx, decider, action, WHOLE, false, collection);
  });
  ({ taskId } = await world.pickUp(decider, 'the agent’s task'));
  ({ credential: delegated } = await mintDocsDelegation(world, decider, taskId, ['docs'], false, [
    'read',
    'write',
  ]));
  const issued = await person({
    command: 'credential.issue',
    scope: [{ collection: 'docs', action: 'write' }],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    purpose: 'File notes for the person',
  });
  if (isCommandRefusal(issued)) throw new Error(`credential.issue refused ${issued.code}`);
  credential = String(issued.detail['credential']);
  clientId = randomUUID();
  await world.db.admin.execute(
    `insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)`,
    [world.business, clientId, `Orchard Dental ${MARK}`, decider.actorId],
  );
  folderId = idOf(await person({ command: 'docs.create_folder', name: 'Handbook' }), 'folderId');
  plainPage = idOf(
    await person({ command: 'docs.create_page', folderId, title: 'Plain', body: 'Plain' }),
    'pageId',
  );
  packPage = randomUUID();
  // The page as a publish files it and a person's move leaves it; its pack is not this proof's.
  await world.db.admin.transaction(async (execute) => {
    await execute('set local session_replication_role = replica');
    await execute(
      `insert into public.docs_pages
         (business_id, id, folder_id, title, body, version, created_by_actor_id,
          updated_by_actor_id, client_id, voice_pack_id)
       values ($1, $2, $3, $4, $4, 1, $5, $5, $6, gen_random_uuid())`,
      [world.business, packPage, folderId, `Voice pack ${MARK}`, decider.actorId, clientId],
    );
  });
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

live('an agent’s tree leaves the page out and keeps its neighbour', async () => {
  const tree = await asAgent({ command: 'docs.tree' });
  expect(codeOf(tree)).toBe('not-a-refusal');
  const text = JSON.stringify(tree);
  expect(text).toContain(plainPage);
  for (const hidden of [packPage, clientId, MARK]) expect(text, hidden).not.toContain(hidden);
});

live('an agent’s read of the page is a made-up page’s answer', async () => {
  const plain = await asAgent({ command: 'docs.page', pageId: plainPage });
  expect(codeOf(plain)).toBe('not-a-refusal');
  const hidden = await asAgent({ command: 'docs.page', pageId: packPage });
  const nothing = await asAgent({ command: 'docs.page', pageId: randomUUID() });
  expect(codeOf(hidden)).toBe('NOT_FOUND');
  expect(hidden).toEqual(nothing);
});

live.each([
  ['an agent', asAgent],
  ['a standing credential', byCredential],
] as const)('%s writes the neighbour and never the page', async (_who, send) => {
  const before = await stored(packPage);
  const save = { command: 'docs.update_page', expectedVersion: 1, body: 'Written' };
  const refused = await send({ ...save, pageId: packPage });
  const nothing = await send({ ...save, pageId: randomUUID() });
  expect(codeOf(refused as never)).toBe('NOT_FOUND');
  expect(refused).toEqual(nothing);
  expect(await stored(packPage)).toEqual(before);
  const own = idOf(
    await person({ command: 'docs.create_page', folderId, title: 'Own', body: 'Own' }),
    'pageId',
  );
  expect(codeOf((await send({ ...save, pageId: own })) as never)).toBe('not-a-refusal');
});
