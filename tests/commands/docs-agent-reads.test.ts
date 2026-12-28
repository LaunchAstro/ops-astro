// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Docs, an agent's reads (#2522): docs.tree and docs.page name the agent's task and are asked on it by a delegation carrying docs; the delegating person's business-scope docs:read is asked; a client's task is refused before any read; no refusal names a folder, page or title.
//
// Docs piece 3b (#2522): an agent reads Docs as it writes them (#2519). `docs.tree` and
// `docs.page` on the agent entry name the task the agent works under in `taskId` and are asked on
// that task by its delegation, which must carry `docs` itself; the reader's grants are the
// delegating person's, whose `docs:read` is asked at business scope; and a task that holds a
// client, or names none in this business, is refused CLIENT_MODEL_USE_OFF before any read (the
// director's ruling, round events 2026-11-15T13:56:52Z): the business's Docs can hold other
// clients' material, and an agent working a client's task must not carry it in. No refusal names
// a folder, page or title.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { expectGrantableFixtures } from '../support/grantable-fixtures.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { enrol, grantTo } from './fixture.ts';
import {
  agentWorld,
  codeOf,
  type AgentWorld,
  type Decider,
  type PickedUp,
} from './agent-fixture.ts';
import { WHOLE } from './time-world.ts';
import { idOf, mintDocsDelegation } from './docs-agent-support.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) {
  console.warn(
    'docs-agent-reads: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

const MARK = `docs-mark-${randomUUID()}`;
const READS = ['docs.tree', 'docs.page'] as const;
/** What `grant.revoke` asks of whoever revokes a business `docs:read`. */
const DOCS_MANAGER = [
  ['task', 'manage'],
  ['access', 'manage'],
  ['docs', 'read'],
] as const;

let world: AgentWorld;
let decider: Decider;
let picked: PickedUp;
let credential: string;
let folderId: string;
let pageId: string;

const asAgent = async (body: Record<string, unknown>, held = credential) =>
  await world.asAgent({ ...body, operationId: randomUUID() }, held);
const read = async (name: (typeof READS)[number], taskId: unknown, held = credential) =>
  await asAgent(
    {
      command: name,
      ...(name === 'docs.page' ? { pageId } : {}),
      ...(taskId === undefined ? {} : { taskId }),
    },
    held,
  );
const names = (answer: unknown): boolean => JSON.stringify(answer).includes(MARK);

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('dar', `docs-agent-reads-${randomUUID().slice(0, 8)}`);
  decider = await world.decider('decider');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, decider, 'write', WHOLE, false, 'docs');
    await grantTo(tx, decider, 'read', WHOLE, false, 'docs');
  });
  picked = await world.pickUp(decider, 'the agent’s task');
  ({ credential } = await mintDocsDelegation(world, decider, picked.taskId, ['docs'], false, [
    'read',
  ]));
  const person = async (body: Record<string, unknown>) =>
    await world.asPerson(decider, { ...body, operationId: randomUUID() });
  folderId = idOf(
    await person({ command: 'docs.create_folder', name: `Handbook ${MARK}` }),
    'folderId',
  );
  pageId = idOf(
    await person({
      command: 'docs.create_page',
      folderId,
      title: `Welcome ${MARK}`,
      body: `# ${MARK}`,
    }),
    'pageId',
  );
}, 180_000);

afterAll(async () => {
  await world?.drop();
});

const live = it.skipIf(serverUrl === undefined);

/** The applied Docs read events the agent's actor left, by command and subject, in chain order. */
async function agentReads(): Promise<readonly string[]> {
  const rows = await world.db.admin.execute<{ command: string; subject: string | null }>(
    `select command, subject_record_id::text as subject from public.audit_events
      where business_id = $1 and command in ('docs.tree', 'docs.page') and actor_id = $2
        and outcome = 'applied' order by seq`,
    [world.business, world.agentActorId],
  );
  return rows.map((row) => `${row.command} ${String(row.subject)}`);
}

live(
  'an agent under its docs:read delegation reads the tree and a page, each read naming its task',
  async () => {
    const tree = await read('docs.tree', picked.taskId);
    expect(codeOf(tree)).toBe('not-a-refusal');
    const detail = (
      tree as { detail?: { folders?: { id: string }[]; pages?: { id: string; title: string }[] } }
    ).detail;
    expect(detail?.folders?.map((f) => f.id)).toContain(folderId);
    expect(detail?.pages?.map((p) => p.id)).toContain(pageId);
    // The tree carries titles, never a body.
    expect(JSON.stringify(detail)).not.toContain(`# ${MARK}`);
    const page = await read('docs.page', picked.taskId);
    expect(codeOf(page)).toBe('not-a-refusal');
    expect((page as { detail?: { document?: { body?: string } } }).detail?.document?.body).toBe(
      `# ${MARK}`,
    );
    expect(await agentReads()).toStrictEqual([
      `docs.tree ${picked.taskId}`,
      `docs.page ${picked.taskId}`,
    ]);
  },
);

live(
  'a task-only delegation without docs is refused DELEGATION_EXCLUDES_OPERATION for both reads',
  async () => {
    const taskOnly = await mintDocsDelegation(world, decider, picked.taskId, ['task'], false, [
      'read',
    ]);
    for (const name of READS) {
      // eslint-disable-next-line no-await-in-loop -- each refusal checked on its own
      const answer = await read(name, picked.taskId, taskOnly.credential);
      expect(codeOf(answer), name).toBe('DELEGATION_EXCLUDES_OPERATION');
      expect(names(answer), name).toBe(false);
    }
  },
);

live(
  'a missing, sibling or made-up task is refused DELEGATION_OUT_OF_PURPOSE for both reads, naming nothing',
  async () => {
    const sibling = await world.pickUp(decider, 'a sibling task');
    for (const name of READS) {
      for (const taskId of [undefined, sibling.taskId, randomUUID()]) {
        // eslint-disable-next-line no-await-in-loop -- each refusal checked on its own
        const answer = await read(name, taskId);
        expect(codeOf(answer), `${name} ${String(taskId)}`).toBe('DELEGATION_OUT_OF_PURPOSE');
        expect(names(answer), name).toBe(false);
      }
    }
  },
);

live(
  'a task that holds a client is refused CLIENT_MODEL_USE_OFF before either read, naming nothing',
  async () => {
    const clientTask = await world.pickUp(decider, 'a client’s task');
    const held = await mintDocsDelegation(world, decider, clientTask.taskId, ['docs'], false, [
      'read',
    ]);
    await world.db.admin.execute(
      `update public.records set uuid_7 = $2::uuid,
          data = data || jsonb_build_object('client', $2::text) where id = $1`,
      [clientTask.taskId, randomUUID()],
    );
    for (const name of READS) {
      // eslint-disable-next-line no-await-in-loop -- each refusal checked on its own
      const answer = await read(name, clientTask.taskId, held.credential);
      expect(codeOf(answer), name).toBe('CLIENT_MODEL_USE_OFF');
      expect(names(answer), name).toBe(false);
    }
  },
);

live(
  'a person whose docs:read covers only the task lends the agent nothing, for both reads',
  async () => {
    const narrow = await world.decider('narrow');
    const task = await world.pickUp(narrow, 'a narrow person’s task');
    await world.db.app.withBusiness(world.business, async (tx) => {
      await grantTo(tx, narrow, 'read', { kind: 'record', id: task.taskId }, false, 'docs');
    });
    const held = await mintDocsDelegation(world, narrow, task.taskId, ['docs'], true, ['read']);
    for (const name of READS) {
      // eslint-disable-next-line no-await-in-loop -- each refusal checked on its own
      const answer = await read(name, task.taskId, held.credential);
      expect(codeOf(answer), name).toBe('SCOPE_NOT_GRANTED');
      expect(names(answer), name).toBe(false);
    }
  },
);

live('a page that is not this business’s answers NOT_FOUND, as a made-up one does', async () => {
  const answer = await asAgent({
    command: 'docs.page',
    pageId: randomUUID(),
    taskId: picked.taskId,
  });
  expect(codeOf(answer)).toBe('NOT_FOUND');
});

/** The same read sent twice under one operation id: the second is a replay of the first. */
const readOnce = (name: (typeof READS)[number], taskId: string, held: string) => {
  const operationId = randomUUID();
  return async () =>
    await world.asAgent(
      { command: name, ...(name === 'docs.page' ? { pageId } : {}), taskId, operationId },
      held,
    );
};

live(
  'a read replayed after its task came to hold a client is refused CLIENT_MODEL_USE_OFF, naming nothing (S2541-1)',
  async () => {
    const task = await world.pickUp(decider, 'a task that gains a client');
    const held = await mintDocsDelegation(world, decider, task.taskId, ['docs'], false, ['read']);
    const sends = READS.map((name) => readOnce(name, task.taskId, held.credential));
    for (const send of sends) {
      // eslint-disable-next-line no-await-in-loop -- each first answer checked on its own
      expect(names(await send())).toBe(true);
    }
    await world.db.admin.execute(
      `update public.records set uuid_7 = $2::uuid,
          data = data || jsonb_build_object('client', $2::text) where id = $1`,
      [task.taskId, randomUUID()],
    );
    for (const [i, send] of sends.entries()) {
      // eslint-disable-next-line no-await-in-loop -- each replay checked on its own
      const again = await send();
      expect(codeOf(again), READS[i]).toBe('CLIENT_MODEL_USE_OFF');
      expect(names(again), READS[i]).toBe(false);
    }
  },
);

live(
  'a read replayed after its person lost business docs:read is refused SCOPE_NOT_GRANTED, naming nothing (S2541-1)',
  async () => {
    const lapsing = await world.decider('lapsing');
    let grantId = '';
    await world.db.app.withBusiness(world.business, async (tx) => {
      grantId = await grantTo(tx, lapsing, 'read', WHOLE, false, 'docs');
    });
    const task = await world.pickUp(lapsing, 'a lapsing person’s task');
    await world.db.app.withBusiness(world.business, async (tx) => {
      await grantTo(tx, lapsing, 'read', { kind: 'record', id: task.taskId }, false, 'docs');
    });
    const held = await mintDocsDelegation(world, lapsing, task.taskId, ['docs'], true, ['read']);
    const sends = READS.map((name) => readOnce(name, task.taskId, held.credential));
    for (const send of sends) {
      // eslint-disable-next-line no-await-in-loop -- each first answer checked on its own
      expect(names(await send())).toBe(true);
    }
    // Docs has no management key: its revoker holds access management and Docs read.
    const docsManager = await enrol(world.db.app, world.business, 'docs-manager');
    await world.db.app.withBusiness(world.business, async (tx) => {
      for (const [collection, action] of DOCS_MANAGER) {
        // eslint-disable-next-line no-await-in-loop -- one grant row each
        await grantTo(tx, docsManager, action, WHOLE, false, collection);
      }
    });
    const revoked = await world.asPerson(docsManager, {
      command: 'grant.revoke',
      operationId: randomUUID(),
      grantId,
    });
    expect(codeOf(revoked), 'grant.revoke').toBe('not-a-refusal');
    for (const [i, send] of sends.entries()) {
      // eslint-disable-next-line no-await-in-loop -- each replay checked on its own
      const again = await send();
      expect(codeOf(again), READS[i]).toBe('SCOPE_NOT_GRANTED');
      expect(names(again), READS[i]).toBe(false);
    }
  },
);

live('every grant held by the Docs read fixtures is grantable', async () => {
  await expectGrantableFixtures(world.db.admin);
});
