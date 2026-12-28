// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Docs, an agent's reads (#2522): a replayed docs.tree or docs.page is judged by its whole serve after the replay's audit-chain wait, so a person's business docs:read that expires in that wait releases no Docs even while a task-scoped read stands.
//
// An agent's Docs read (#2522) replayed under one operation id is served again, and judged by
// that serve after acquiring the business's audit-chain lock. The person's business-scope
// docs:read can run out in that wait while
// a read on the task alone still stands: the replay is refused SCOPE_NOT_GRANTED and names no
// folder, page or title. The fixture holds the chain until the grant has expired.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waiterOf } from '../support/lock-wait-race.ts';
import { grantTo } from './fixture.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { WHOLE } from './time-world.ts';
import { idOf, mintDocsDelegation } from './docs-agent-support.ts';

const serverUrl = databaseUrlFromEnvironment();
const MARK = `docs-mark-${randomUUID()}`;
const READS = ['docs.tree', 'docs.page'] as const;
type Answer = Awaited<ReturnType<AgentWorld['asAgent']>>;

let world: AgentWorld;
let pageId: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('dre', `docs-read-expiry-${randomUUID().slice(0, 8)}`);
  const author = await world.decider('author');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, author, 'write', WHOLE, false, 'docs');
  });
  const person = async (body: Record<string, unknown>) =>
    await world.asPerson(author, { ...body, operationId: randomUUID() });
  const folderId = idOf(
    await person({ command: 'docs.create_folder', name: `Handbook ${MARK}` }),
    'folderId',
  );
  pageId = idOf(
    await person({ command: 'docs.create_page', folderId, title: `Welcome ${MARK}`, body: MARK }),
    'pageId',
  );
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

const names = (answer: unknown): boolean => JSON.stringify(answer).includes(MARK);

/** A person reading Docs at business scope and on their task, the agent's delegation from them. */
async function lapsing(name: string) {
  const person: Decider = await world.decider(`expiring ${name}`);
  const grantId = await world.db.app.withBusiness(
    world.business,
    async (tx) => await grantTo(tx, person, 'read', WHOLE, false, 'docs'),
  );
  const task = await world.pickUp(person, `an expiring person’s task, ${name}`);
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, person, 'read', { kind: 'record', id: task.taskId }, false, 'docs');
  });
  const held = await mintDocsDelegation(world, person, task.taskId, ['docs'], true, ['read']);
  return { grantId, taskId: task.taskId, credential: held.credential };
}

/** Waits until the database's clock is past grant `id`'s expiry. */
async function pastExpiry(id: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const [row] = await world.db.admin.execute<{ readonly past: boolean }>(
      'select expires_at < clock_timestamp() as past from public.grants where id = $1',
      [id],
    );
    if (row?.past === true) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  }
  throw new Error(`grant ${id} never expired`);
}

/** `body` replayed on its own connection while the audit chain is held until `grantId` expires. */
async function replayedInTheWait(body: object, credential: string, grantId: string) {
  const replayer = connect(world.db.appUrl);
  try {
    const chain = await hold(world.db, async (execute) => {
      await execute('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [
        world.business,
      ]);
    });
    let replaying: Promise<Answer> | undefined;
    try {
      const agent = { provider: 'supabase', subject: world.agentSubject() } as const;
      replaying = executeAgentCommand(replayer, world.business, agent, credential, body as never);
      await waiterOf(world.db, chain);
      await pastExpiry(grantId);
    } finally {
      await chain.letGo();
    }
    return await replaying;
  } finally {
    await replayer.close();
  }
}

it.skipIf(serverUrl === undefined).each(READS)(
  '%s replayed while the business docs:read expires in its audit wait is refused, naming nothing',
  async (name) => {
    const { grantId, taskId, credential } = await lapsing(name);
    const body = {
      command: name,
      ...(name === 'docs.page' ? { pageId } : {}),
      taskId,
      operationId: randomUUID(),
    };
    expect(names(await world.asAgent(body, credential))).toBe(true);
    await world.db.admin.execute(
      `update public.grants set expires_at = clock_timestamp() + interval '2 seconds' where id = $1`,
      [grantId],
    );
    const again = await replayedInTheWait(body, credential, grantId);
    expect({ code: codeOf(again), names: names(again) }).toStrictEqual({
      code: 'SCOPE_NOT_GRANTED',
      names: false,
    });
  },
);
