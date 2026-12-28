// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Moving an existing page within a client's Docs and erasing that client both complete without a deadlock, leaving no folders, pages or saved versions for that client.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { agentWorld, codeOf, type AgentWorld, type Decider } from './agent-fixture.ts';
import { grantTo } from './fixture.ts';
import { WHOLE } from './time-world.ts';
import { idOf } from './docs-agent-support.ts';
import { heldAt } from './held-statement.ts';

const serverUrl = databaseUrlFromEnvironment();
let world: AgentWorld;
let person: Decider;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('dcm', `docs-page-erasure-${randomUUID().slice(0, 8)}`);
  person = await world.decider('Fictional writer');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, person, 'write', WHOLE, false, 'docs');
  });
});

afterAll(async () => {
  if (world !== undefined) await world.drop();
});

const send = async (body: Record<string, unknown>) =>
  await world.asPerson(person, { ...body, operationId: randomUUID() });

/** Settle database errors too, so a deadlock on either connection fails an assertion. */
const settled = async (run: Promise<unknown>): Promise<string> =>
  await run.then(
    (answer) => (answer === null ? 'removed' : codeOf(answer as never)),
    (error: unknown) => `threw ${String((error as { readonly code?: string }).code ?? error)}`,
  );

async function untilRemovalWaits(observer: ReturnType<typeof connectAsAdmin>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- observe this deletion's lock before releasing the move
    const [row] = await observer.execute<{ readonly waiting: number }>(
      `select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query like 'delete from public.clients%'`,
    );
    if ((row?.waiting ?? 0) > 0) return;
    // oxlint-disable-next-line no-await-in-loop -- bounded observation of the other transaction
    await delay(25);
  }
  throw new Error('client erasure never waited on the page move');
}

async function clientPage() {
  const clientId = randomUUID();
  await world.db.admin.execute(
    'insert into public.clients (business_id, id, name, created_by_actor_id) values ($1,$2,$3,$4)',
    [world.business, clientId, 'Fictional Banksia Dental', person.actorId],
  );
  const root = idOf(await send({ command: 'docs.create_folder', clientId }), 'folderId');
  const child = idOf(
    await send({ command: 'docs.create_folder', parentId: root, name: 'Reports' }),
    'folderId',
  );
  const pageId = idOf(
    await send({ command: 'docs.create_page', folderId: root, title: 'Notes', body: 'Draft' }),
    'pageId',
  );
  return { clientId, root, child, pageId };
}

it.skipIf(serverUrl === undefined)(
  'moving a page into a child folder serialises with client erasure without a deadlock',
  async () => {
    const { clientId, root, child, pageId } = await clientPage();
    const url = new URL(serverUrl ?? '');
    url.pathname = `/${world.db.name}`;
    const observer = connectAsAdmin(url.toString());
    let removal = Promise.resolve('never sent');
    try {
      const moved = await settled(
        heldAt(
          world.db.appUrl,
          'select id, title, body, folder_id, version from public.docs_pages',
          async (database) =>
            await executeCommand(database, world.business, person.presented, 'api', {
              command: 'docs.update_page',
              pageId,
              folderId: child,
              expectedVersion: 1,
              operationId: randomUUID(),
            }),
          async () => {
            removal = settled(
              world.db.admin
                .execute('delete from public.clients where business_id=$1 and id=$2', [
                  world.business,
                  clientId,
                ])
                .then(() => null),
            );
            await untilRemovalWaits(observer);
          },
        ),
      );
      expect(moved).toBe('not-a-refusal');
      expect(await removal).toBe('removed');
      const remaining = await world.db.admin.execute(
        `select id from public.docs_folders where business_id=$1 and id in ($2,$3)
         union all select id from public.docs_pages where business_id=$1 and id=$4
         union all select page_id from public.docs_page_versions where business_id=$1 and page_id=$4`,
        [world.business, root, child, pageId],
      );
      expect(remaining).toEqual([]);
    } finally {
      await observer.close();
    }
  },
);
