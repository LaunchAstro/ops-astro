// SPDX-License-Identifier: AGPL-3.0-only
//
// An agent reaches no client's folder even when a person moves folders while the agent works. Each
// agent command runs on a connection of its own and is held just after a named statement answers;
// a teammate then moves a folder into or out of a client's folder (and files a page there), and
// the command goes on. What the agent gets never names the client's folder or anything put in it,
// and its write never lands in one or takes a page out of one. Every name is made up.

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
/** The page statement's own text. */
const PAGE_STATEMENT = 'updated_at as "updatedAt"';
/** The client-folder statement's own text, the one an agent's write asks first and again after. */
const HELD_STATEMENT = 'with recursive held as (';

const person = async (body: Record<string, unknown>) =>
  await world.asPerson(decider, { ...body, operationId: randomUUID() });
/** A folder the person makes, under `parentId` or at the top; its name made unique. */
const folderOf = async (name: string, parentId?: string) =>
  idOf(
    await person({
      command: 'docs.create_folder',
      name: `${name} ${randomUUID().slice(0, 6)}`,
      ...(parentId === undefined ? {} : { parentId }),
    }),
    'folderId',
  );
/** A page the person files in `folderId`. */
const pageIn = async (folderId: string, body: string) =>
  idOf(await person({ command: 'docs.create_page', folderId, title: 'Notes', body }), 'pageId');
/** The page as stored. */
const stored = async (pageId: string) =>
  (
    await world.db.admin.execute<{ body: string; folder: string; version: number }>(
      'select body, folder_id::text as folder, version from public.docs_pages where business_id = $1 and id = $2',
      [world.business, pageId],
    )
  )[0];
/** The teammate moves `folderId` under `parentId`, or to the top. */
const moveFolder = async (folderId: string, parentId?: string): Promise<void> => {
  await teammateDoes({
    command: 'docs.move_folder',
    folderId,
    ...(parentId === undefined ? {} : { parentId }),
  });
};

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

/** A transaction whose `occurrence`th statement naming `marker`, once answered, waits for `held`. */
function holding(
  tx: TransactionQuery,
  gate: {
    marker: string;
    occurrence: number;
    seen: { count: number };
    reached: () => void;
    held: Promise<void>;
  },
) {
  return new Proxy(tx, {
    get(target, key) {
      if (key === 'query')
        return async (sql: string, args?: readonly unknown[]) => {
          const rows = await target.query(sql, args as never);
          if (sql.includes(gate.marker) && ++gate.seen.count === gate.occurrence) {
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

/** The agent's `body`, held after its `occurrence`th statement naming `marker` while `meanwhile` runs. */
async function agentHeldAt(
  body: Record<string, unknown>,
  marker: string,
  meanwhile: () => Promise<void>,
  occurrence = 1,
) {
  const seen = { count: 0 };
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
        async (tx) =>
          await run(
            holding(tx, { marker, occurrence, seen, reached: at.fire, held: release.fired }),
          ),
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
  // A command that ends without the statement is no race: say so, never wait for ever.
  await Promise.race([
    at.fired,
    running.then(() => {
      throw new Error(`the agent's command ended before a statement naming ${marker}`);
    }),
  ]);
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
    const moving = await folderOf('Leaving soon', clientFolder);
    const tree = await agentHeldAt({ command: 'docs.tree' }, TREE_STATEMENT, async () => {
      await moveFolder(moving);
    });
    expect(codeOf(tree as never)).toBe('not-a-refusal');
    expect(JSON.stringify(tree)).not.toContain(clientFolder);
  },
);

it.skipIf(serverUrl === undefined)(
  "a page a person files in a folder just moved into a client's folder never shows in an agent's tree read meanwhile",
  async () => {
    const joining = await folderOf('Joining soon');
    const title = `Private plan ${randomUUID().slice(0, 8)}`;
    let pageId = '';
    const tree = await agentHeldAt({ command: 'docs.tree' }, TREE_STATEMENT, async () => {
      await moveFolder(joining, clientFolder);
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
    const folder = await folderOf('Moving in');
    const pageId = await pageIn(folder, 'Original');
    const saved = await agentHeldAt(
      { command: 'docs.update_page', pageId, expectedVersion: 1, body: 'Written by the agent' },
      HELD_STATEMENT,
      async () => await moveFolder(folder, clientFolder),
    );
    expect(codeOf(saved as never)).toBe('NOT_FOUND');
    expect(await stored(pageId)).toEqual({ body: 'Original', folder, version: 1 });
  },
);

it.skipIf(serverUrl === undefined)(
  "an agent's page read never returns a page that sat under a client's folder all the while",
  async () => {
    const reports = await folderOf('Reports', clientFolder);
    const pageId = await pageIn(reports, 'Kept in');
    const read = await agentHeldAt({ command: 'docs.page', pageId }, PAGE_STATEMENT, async () => {
      await teammateDoes({
        command: 'docs.update_page',
        pageId,
        expectedVersion: 1,
        folderId: clientFolder,
      });
      await moveFolder(reports);
    });
    expect(codeOf(read as never)).toBe('NOT_FOUND');
    expect(JSON.stringify(read)).not.toContain('Kept in');
  },
);

it.skipIf(serverUrl === undefined)(
  "an agent never moves a page out of a folder a person has just moved into a client's folder",
  async () => {
    const drafts = await folderOf('Drafts');
    const handbook = await folderOf('Handbook');
    const pageId = await pageIn(drafts, 'Stays put');
    const moved = await agentHeldAt(
      { command: 'docs.update_page', pageId, expectedVersion: 1, folderId: handbook },
      HELD_STATEMENT,
      async () => await moveFolder(drafts, clientFolder),
    );
    expect(codeOf(moved as never)).toBe('NOT_FOUND');
    expect(await stored(pageId)).toEqual({ body: 'Stays put', folder: drafts, version: 1 });
  },
);
