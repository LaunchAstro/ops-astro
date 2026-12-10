// SPDX-License-Identifier: AGPL-3.0-only
//
// An agent's Docs tree names no client's folder even when a person moves a folder out of one while
// the agent reads. The agent's read, on a connection of its own, is held just after its tree
// statement answers; a teammate then moves a folder from under the client's folder to the top of
// the tree, and the read goes on. The tree the agent gets leaves out
// every folder that sat under a client's folder in what it read, so the client's folder id never
// shows as another folder's parent. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { connect, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import type { TransactionQuery } from '../../packages/core-records/src/tenancy/transaction.ts';
import { grantTo } from './fixture.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { WHOLE } from './time-world.ts';
import { idOf, mintDocsDelegation } from './docs-agent-support.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) {
  console.warn(
    'docs-client-folder-agent-race: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

let world: AgentWorld;
let decider: Decider;
let teammate: Decider;
let taskId: string;
let credential: string;
let clientFolder: string;

/** The tree statement's own text, the one the agent's read is held after. */
const TREE_STATEMENT = 'left join public.clients c';

const person = async (body: Record<string, unknown>) =>
  await world.asPerson(decider, { ...body, operationId: randomUUID() });

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('dcr', `docs-client-race-${randomUUID().slice(0, 8)}`);
  decider = await world.decider('decider');
  teammate = await world.decider('teammate');
  await world.db.app.withBusiness(world.business, async (tx) => {
    for (const each of [decider, teammate]) {
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time on one transaction
      await grantTo(tx, each, 'write', WHOLE, false, 'docs');
      // oxlint-disable-next-line no-await-in-loop -- one grant at a time on one transaction
      await grantTo(tx, each, 'read', WHOLE, false, 'docs');
    }
  });
  ({ taskId } = await world.pickUp(decider, 'the agent’s task'));
  ({ credential } = await mintDocsDelegation(world, decider, taskId, ['docs'], false, [
    'read',
    'write',
  ]));
  const clientId = randomUUID();
  await world.db.admin.execute(
    `insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)`,
    [world.business, clientId, 'Juniper Physio', decider.actorId],
  );
  clientFolder = idOf(await person({ command: 'docs.create_folder', clientId }), 'folderId');
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

const NOTHING = (): void => undefined;

/** A promise and the call that settles it. */
function signal(): { readonly fire: () => void; readonly fired: Promise<void> } {
  let settle = NOTHING;
  const fired = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { fire: () => settle(), fired };
}

/** A transaction whose tree statement, once answered, waits for `held` before the read goes on. */
function holding(tx: TransactionQuery, gate: { reached: () => void; held: Promise<void> }) {
  return new Proxy(tx, {
    get(target, key) {
      if (key === 'query')
        return async (sql: string, args?: readonly unknown[]) => {
          const rows = await target.query(sql, args as never);
          if (sql.includes(TREE_STATEMENT)) {
            gate.reached();
            await gate.held;
          }
          return rows;
        };
      if (key === 'savepoint')
        return async (work: (inner: TransactionQuery) => Promise<void>) =>
          await target.savepoint(async (inner) => await work(holding(inner, gate)));
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

it.skipIf(serverUrl === undefined)(
  "a folder a person moves out of a client's folder while an agent reads the tree never shows the client's folder as its parent",
  async () => {
    const moving = idOf(
      await person({ command: 'docs.create_folder', name: 'Leaving soon', parentId: clientFolder }),
      'folderId',
    );
    const at = signal();
    const release = signal();
    const reached = at.fire;
    const held = release.fired;
    // Its own connection, as each side of a race has: the shared pool holds one.
    const own = connect(world.db.appUrl);
    const database: Database = {
      log: own.log,
      close: async () => await own.close(),
      withBusiness: async (business, run, options) =>
        await own.withBusiness(
          business,
          async (tx) => await run(holding(tx, { reached, held })),
          options,
        ),
    };
    const reading = executeAgentCommand(
      database,
      world.business,
      { provider: 'supabase', subject: world.agentSubject() },
      credential,
      { command: 'docs.tree', taskId, operationId: randomUUID() } as never,
    );
    await at.fired;
    try {
      const moved = await world.asPerson(teammate, {
        command: 'docs.move_folder',
        folderId: moving,
        operationId: randomUUID(),
      });
      expect(codeOf(moved)).toBe('not-a-refusal');
    } finally {
      release.fire();
    }
    const tree = await reading.finally(async () => await own.close());
    expect(codeOf(tree as never)).toBe('not-a-refusal');
    expect(JSON.stringify(tree)).not.toContain(clientFolder);
  },
);
