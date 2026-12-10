// SPDX-License-Identifier: AGPL-3.0-only
//
// An agent reaches no client's folder even when a person moves folders while the agent works. Each
// agent command runs on a connection of its own and is held just after a named statement answers;
// a teammate then moves a folder into or out of a client's folder (and files a page there), and
// the command goes on. What the agent gets never names the client's folder or anything put in it,
// and its write never lands in one. Every name is made up.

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

/** The tree statement's own text. */
const TREE_STATEMENT = 'left join public.clients c';
/** The page statement's own text, the one an agent's page write asks first. */
const PAGE_STATEMENT = 'updated_at as "updatedAt"';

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

/** A transaction whose statement naming `marker`, once answered, waits for `held` before going on. */
function holding(
  tx: TransactionQuery,
  gate: { marker: string; reached: () => void; held: Promise<void> },
) {
  return new Proxy(tx, {
    get(target, key) {
      if (key === 'query')
        return async (sql: string, args?: readonly unknown[]) => {
          const rows = await target.query(sql, args as never);
          if (sql.includes(gate.marker)) {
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

/** The agent's `body`, held after its statement naming `marker` while `meanwhile` runs. */
async function agentHeldAt(
  body: Record<string, unknown>,
  marker: string,
  meanwhile: () => Promise<void>,
) {
  const at = signal();
  const release = signal();
  // Its own connection, as each side of a race has: the shared pool holds one.
  const own = connect(world.db.appUrl);
  const database: Database = {
    log: own.log,
    close: async () => await own.close(),
    withBusiness: async (business, run, options) =>
      await own.withBusiness(
        business,
        async (tx) => await run(holding(tx, { marker, reached: at.fire, held: release.fired })),
        options,
      ),
  };
  const running = executeAgentCommand(
    database,
    world.business,
    { provider: 'supabase', subject: world.agentSubject() },
    credential,
    { ...body, taskId, operationId: randomUUID() } as never,
  );
  await at.fired;
  try {
    await meanwhile();
  } finally {
    release.fire();
  }
  return await running.finally(async () => await own.close());
}

/** The teammate's command, which must apply. */
async function teammateDoes(body: Record<string, unknown>) {
  const answer = await world.asPerson(teammate, { ...body, operationId: randomUUID() });
  expect(codeOf(answer)).toBe('not-a-refusal');
  return answer;
}

it.skipIf(serverUrl === undefined)(
  "a folder a person moves out of a client's folder while an agent reads the tree never shows the client's folder as its parent",
  async () => {
    const moving = idOf(
      await person({ command: 'docs.create_folder', name: 'Leaving soon', parentId: clientFolder }),
      'folderId',
    );
    const tree = await agentHeldAt({ command: 'docs.tree' }, TREE_STATEMENT, async () => {
      await teammateDoes({ command: 'docs.move_folder', folderId: moving });
    });
    expect(codeOf(tree as never)).toBe('not-a-refusal');
    expect(JSON.stringify(tree)).not.toContain(clientFolder);
  },
);

it.skipIf(serverUrl === undefined)(
  "a page a person files in a folder just moved into a client's folder never shows in an agent's tree read meanwhile",
  async () => {
    const joining = idOf(
      await person({
        command: 'docs.create_folder',
        name: `Joining soon ${randomUUID().slice(0, 6)}`,
      }),
      'folderId',
    );
    const title = `Private plan ${randomUUID().slice(0, 8)}`;
    let pageId = '';
    const tree = await agentHeldAt({ command: 'docs.tree' }, TREE_STATEMENT, async () => {
      await teammateDoes({
        command: 'docs.move_folder',
        folderId: joining,
        parentId: clientFolder,
      });
      pageId = idOf(
        await teammateDoes({ command: 'docs.create_page', folderId: joining, title, body: 'Kept' }),
        'pageId',
      );
    });
    expect(codeOf(tree as never)).toBe('not-a-refusal');
    expect(JSON.stringify(tree)).not.toContain(title);
    expect(JSON.stringify(tree)).not.toContain(pageId);
  },
);

it.skipIf(serverUrl === undefined)(
  "an agent's page save never lands once a person has moved the page's folder into a client's folder",
  async () => {
    const folder = idOf(
      await person({
        command: 'docs.create_folder',
        name: `Moving in ${randomUUID().slice(0, 6)}`,
      }),
      'folderId',
    );
    const pageId = idOf(
      await person({
        command: 'docs.create_page',
        folderId: folder,
        title: 'Working page',
        body: 'Original',
      }),
      'pageId',
    );
    const saved = await agentHeldAt(
      { command: 'docs.update_page', pageId, expectedVersion: 1, body: 'Written by the agent' },
      PAGE_STATEMENT,
      async () => {
        await teammateDoes({
          command: 'docs.move_folder',
          folderId: folder,
          parentId: clientFolder,
        });
      },
    );
    expect(codeOf(saved as never)).toBe('NOT_FOUND');
    const [stored] = await world.db.admin.execute<{ body: string; version: number }>(
      'select body, version from public.docs_pages where business_id = $1 and id = $2',
      [world.business, pageId],
    );
    expect(stored).toEqual({ body: 'Original', version: 1 });
  },
);
