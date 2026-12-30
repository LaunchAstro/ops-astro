// SPDX-License-Identifier: AGPL-3.0-only
//
// An agent's list of Docs keeps to its client: the broker's Docs results keep the same bounds as
// the agent's own Docs reads (`docs-agent.ts`). Every name is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { docsResult } from '../../packages/core-custody/src/broker-docs.ts';
import { appliedDetail, asPerson } from '../runtime/schedules-harness.ts';
import { noDatabase, s, useBrokerWorld } from './broker-world.ts';
import { grantDocs, operationOf, readyRead } from './docs-turn-world.ts';

const MARK = `orchard-${randomUUID().slice(0, 8)}`;

useBrokerWorld('docs_clients');
let clientId: string;
let clientFolder: string;

const person = async (body: Readonly<Record<string, unknown>>) =>
  appliedDetail(await asPerson(s, { operationId: randomUUID(), ...body }), 'Docs by a person');

beforeAll(async () => {
  if (noDatabase) return;
  await grantDocs();
  clientId = randomUUID();
  await s.db.admin.execute(
    `insert into public.clients (business_id, id, name, created_by_actor_id) values ($1, $2, $3, $4)`,
    [s.business, clientId, `Orchard Dental ${MARK}`, s.decider.actorId],
  );
  clientFolder = String((await person({ command: 'docs.create_folder', clientId }))['folderId']);
  await person({
    command: 'docs.create_page',
    folderId: clientFolder,
    title: `Plan ${MARK}`,
    body: MARK,
  });
});

const live = it.skipIf(noDatabase);

const released = async (
  work: Awaited<ReturnType<typeof readyRead>>['work'],
  name: string,
  args: Readonly<Record<string, unknown>>,
) =>
  await s.db.app.withBusiness(
    s.business,
    async (tx) =>
      await docsResult(tx, String(work.picked['leaseId']), work.taskId, operationOf(work), {
        id: 'c1',
        name,
        args,
      }),
  );

live('a tree names no client’s folder, nor anything under it', async () => {
  const { work, seeded } = await readyRead('docs.tree', {});
  const tree = await released(work, 'docs.tree', {});
  expect(tree).toContain(seeded.pageId);
  for (const hidden of [clientFolder, clientId, MARK]) expect(tree, hidden).not.toContain(hidden);
});

live('a page moved into a client’s folder after the agent read it is not released', async () => {
  const { work, seeded } = await readyRead();
  const { pageId } = seeded;
  expect(await released(work, 'docs.page', { pageId })).toContain('BROKER_DOCS_MARK');
  await person({
    command: 'docs.update_page',
    pageId,
    expectedVersion: 1,
    folderId: clientFolder,
  });
  expect(await released(work, 'docs.page', { pageId })).toBeUndefined();
});
