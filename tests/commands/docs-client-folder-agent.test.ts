// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's Docs folder is opened by a person: an agent whose delegation carries docs:write and
// that names a client in `docs.create_folder` is refused on `clientId`, with or without a name,
// and nothing is written. Its ordinary folder filing is unchanged. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { grantTo } from './fixture.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { WHOLE } from './time-world.ts';
import { docsRowCount, mintDocsDelegation } from './docs-agent-support.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) {
  console.warn(
    'docs-client-folder-agent: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

let world: AgentWorld;
let decider: Decider;
let taskId: string;
let credential: string;
let clientId: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('dcf', `docs-client-folder-${randomUUID().slice(0, 8)}`);
  decider = await world.decider('decider');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, decider, 'write', WHOLE, false, 'docs');
  });
  ({ taskId } = await world.pickUp(decider, 'the agent’s task'));
  ({ credential } = await mintDocsDelegation(world, decider, taskId, ['docs']));
  clientId = randomUUID();
  await world.db.admin.execute(
    `insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)`,
    [world.business, clientId, `Orchard Dental ${randomUUID().slice(0, 6)}`, decider.actorId],
  );
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

const live = it.skipIf(serverUrl === undefined);

const asAgent = async (body: Record<string, unknown>) =>
  await world.asAgent({ ...body, taskId, operationId: randomUUID() }, credential);

live(
  'an agent naming a client in docs.create_folder is refused on clientId and writes nothing',
  async () => {
    const before = await docsRowCount(world);
    for (const body of [{ clientId }, { clientId, name: 'Notes' }]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const answer = await asAgent({ command: 'docs.create_folder', ...body });
      expect(codeOf(answer), JSON.stringify(body)).toBe('COMMAND_BODY_INVALID');
      expect(isCommandRefusal(answer) ? answer.names : [], JSON.stringify(body)).toEqual([
        'clientId',
      ]);
    }
    expect(await docsRowCount(world)).toBe(before);
    const filed = await asAgent({ command: 'docs.create_folder', name: 'Agent notes' });
    expect(codeOf(filed)).toBe('not-a-refusal');
  },
);
