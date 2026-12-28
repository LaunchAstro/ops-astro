// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: The tasks kept with a reply (#3860): given to the chat's owner by the rule task.read asks, a map's ticket included; never through a plain parent, never through a map to a role outside the team, and a client's task to nobody and to no model.
//
// #3860 against Postgres (`chat-created-fixture.ts`): the tasks kept with a
// reply are given to the chat's owner by the rule `task.read` asks, so a
// ticket reached through its map is given as one granted by name is. A plain
// parent's grant reaches no subtask, a role that is not the team's is let
// through no map, and a task that has become a client's is given to nobody and
// reaches no model, whoever may read it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { revokeGrant } from '../../packages/core-records/src/index.ts';
import { addClient, grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { block, chatWorld, lastSeen, type ChatWorld } from './chat-created-fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

type Scope = Parameters<typeof grantTo>[3];

// eslint-disable-next-line max-lines-per-function -- one world, each way a kept task is reached
describe.skipIf(serverUrl === undefined)('the tasks kept with a reply', () => {
  let c: ChatWorld;

  beforeAll(async () => {
    c = await chatWorld('reply_tasks_reach');
  }, 180_000);

  afterAll(async () => {
    await c?.close();
  });

  /** A member's chat with one created task, and the reply that was kept with it. */
  async function chat(name: string) {
    const { who, read } = await c.member(name);
    const { conversationId, task } = await c.created(who, `Task of ${name}`);
    c.state.says = block('{"action":"edit","title":"Renamed"}');
    const operationId = randomUUID();
    const { reply } = await c.say(who, conversationId, 'Rename it', operationId);
    expect(reply.targets).toMatchObject({ pick: false, tasks: [{ n: 1, taskId: task }] });
    return { who, read, conversationId, task, operationId, reply };
  }

  /** The business-wide read ends, and a read at `scope` alone takes its place. */
  async function readsOnly(who: Member, read: string, scope: Scope): Promise<void> {
    const { db, business } = c.fixture;
    await db.app.withBusiness(business, async (tx) => {
      await revokeGrant(tx, read);
      await grantTo(tx, who, 'read', scope);
    });
  }

  /** `task` filed by the owner under a new task of this type. */
  async function filedUnder(task: string, body: Readonly<Record<string, unknown>>) {
    const parent = await c.w.as(c.w.owner, 'task.create', {
      fields: { title: 'What it is filed under' },
      ...body,
    });
    expect(parent.status).toBe(200);
    const parentId = String(parent.body['recordId']);
    const filed = await c.w.as(c.w.owner, 'task.reparent', {
      operationId: randomUUID(),
      recordId: task,
      expectedRevision: await c.revisionOf(task),
      parentId,
    });
    expect(filed.status).toBe(200);
    return parentId;
  }

  const readsTask = async (who: Member, recordId: string): Promise<boolean> =>
    (await c.w.as(who, 'task.read', { recordId })).status === 200;

  /** The targets the conversation's read gives `who` with that reply. */
  async function given(who: Member, conversationId: string, messageId: string): Promise<unknown> {
    const answer = await c.w.as(who, 'conversation.read', { conversationId });
    expect(answer.status).toBe(200);
    const messages = answer.body['messages'] as Record<string, unknown>[];
    return messages.find((message) => message['id'] === messageId)?.['targets'];
  }

  it('gives a map’s ticket to the map’s reader, in the read and in the replay, and never to a role that is not the team’s', async () => {
    const { who, read, conversationId, task, operationId, reply } = await chat('map-reader');
    const map = await filedUnder(task, { taskType: 'map' });
    await readsOnly(who, read, { kind: 'record', id: map });
    expect(await readsTask(who, task)).toBe(true);
    expect(await given(who, conversationId, reply.messageId)).toStrictEqual(reply.targets);
    const replayed = await c.say(who, conversationId, 'Rename it', operationId);
    expect(replayed.reply.targets).toStrictEqual(reply.targets);
    await c.fixture.db.admin.execute(
      `update public.memberships set role_key = 'client' where business_id = $1 and person_id = $2`,
      [c.fixture.business, who.personId],
    );
    expect(await given(who, conversationId, reply.messageId)).toStrictEqual({
      pick: false,
      tasks: [],
    });
  });

  it('gives a subtask to nobody through a grant on its plain parent', async () => {
    const { who, read, conversationId, task, reply } = await chat('parent-reader');
    const parent = await filedUnder(task, {});
    await readsOnly(who, read, { kind: 'record', id: parent });
    expect(await readsTask(who, task)).toBe(false);
    expect(await given(who, conversationId, reply.messageId)).toStrictEqual({
      pick: false,
      tasks: [],
    });
  });

  it('leaves out a task that has become a client’s, for a reader of the whole business and for staff on that client, and sends it to no model', async () => {
    const { who, read, conversationId, task, reply } = await chat('client-staff');
    const { db, business } = c.fixture;
    const clientId = randomUUID();
    await addClient(db.app, business, clientId, c.w.owner);
    const linked = await c.w.as(c.w.owner, 'task.set_party', {
      operationId: randomUUID(),
      recordId: task,
      expectedRevision: await c.revisionOf(task),
      fields: { client: clientId },
    });
    expect(linked.status).toBe(200);
    const none = { pick: false, tasks: [] };
    expect(await readsTask(who, task)).toBe(true);
    expect(await given(who, conversationId, reply.messageId)).toStrictEqual(none);
    await readsOnly(who, read, { kind: 'party', id: clientId });
    expect(await readsTask(who, task)).toBe(true);
    expect(await given(who, conversationId, reply.messageId)).toStrictEqual(none);
    c.state.says = 'Noted.';
    await c.say(who, conversationId, 'Anything else?');
    expect(lastSeen(c.model).body).not.toContain('Task of client-staff');
    expect(lastSeen(c.model).body).not.toContain(task);
  });
});
