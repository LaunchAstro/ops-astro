// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Conversation reach (#3812): staff on the task's client start and read a conversation on it, a map's reader sees its ticket's; other clients' staff are told nothing of the task, a key out of reach and one that names nothing are one answer, and a client's task reaches no model.
//
// A conversation on a task answers whoever `task.read` answers (#3812): staff
// who reach the task through its client, and a map's reader for its tickets. A
// reader without the task is told what they were before, and a client's task
// still reaches no model.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { addClient, enrol, grantTo, type Member } from '../commands/fixture.ts';
import { composedWith, localModel, type LocalModel } from './aw-03-exchange-fixture.ts';
import {
  CONVERSATION,
  conversationWorld,
  started,
  type ConversationWorld,
} from './aw-03-fixture.ts';
import { createApiFixture } from './fixture.ts';

type Scope = Parameters<typeof grantTo>[3];
type Grant = readonly ['read' | 'write', Scope, string];

let w: ConversationWorld;
let model: LocalModel;
const SUBJECT = 'The client’s launch';

/** A member of the team holding exactly these grants. */
async function staff(name: string, grants: readonly Grant[]): Promise<Member> {
  const { db, business } = w.fixture;
  const member = await enrol(db.app, business, name);
  await db.app.withBusiness(business, async (tx) => {
    for (const [action, scope, collection] of grants) {
      // eslint-disable-next-line no-await-in-loop -- one transaction, one statement at a time
      await grantTo(tx, member, action, scope, false, collection);
    }
  });
  return member;
}
const OWN: Grant = ['write', undefined, CONVERSATION];
const ANY: Grant = ['read', undefined, CONVERSATION];
const onClient = (id: string): Grant => ['read', { kind: 'party', id }, 'task'];
const onTask = (id: string): Grant => ['read', { kind: 'record', id }, 'task'];

const client = async (): Promise<string> => {
  const id = randomUUID();
  await addClient(w.fixture.db.app, w.fixture.business, id, w.owner);
  return id;
};
const task = async (body: Readonly<Record<string, unknown>> = {}): Promise<string> => {
  const made = await w.as(w.owner, 'task.create', { fields: { title: SUBJECT }, ...body });
  expect(made.status).toBe(200);
  return String(made.body['recordId']);
};
async function clientTask(
  clientId: string,
): Promise<{ readonly id: string; readonly key: string }> {
  const id = await task();
  const [row] = await w.fixture.db.admin.execute<{ readonly key: string; readonly at: number }>(
    'select txt_1 as key, revision::int as at from public.records where id = $1',
    [id],
  );
  const placed = await w.as(w.owner, 'task.set_party', {
    operationId: randomUUID(),
    recordId: id,
    expectedRevision: row?.at,
    fields: { client: clientId },
  });
  expect(placed.status).toBe(200);
  return { id, key: row?.key ?? '' };
}
const read = async (member: Member, conversationId: string) => {
  const answer = await w.as(member, 'conversation.read', { conversationId });
  expect(answer.status).toBe(200);
  return answer.body['conversation'] as Readonly<Record<string, unknown>>;
};
const about = async (id: string): Promise<string> =>
  await started(w, w.owner, {
    scope: { kind: 'task', id },
    subject: SUBJECT,
    body: 'Where is it?',
  });

beforeAll(async () => {
  model = await localModel();
  const fixture = await createApiFixture('conversation_reach');
  w = await conversationWorld({ fixture, api: composedWith(fixture, model.exchange) });
  await fixture.db.app.withBusiness(fixture.business, async (tx) => {
    await grantTo(tx, w.owner, 'share');
  });
}, 180_000);
afterAll(async () => {
  await model?.close();
  await w?.drop();
});

describe.skipIf(serverUrl === undefined)('a conversation on a task', () => {
  it('is started by staff on the task’s client, asks no model, and is refused to staff on another', async () => {
    const [mine, other] = [await client(), await client()];
    const { id } = await clientTask(mine);
    const start = { body: 'How is this going?', scope: { kind: 'task', id } };
    const opened = await w.as(
      await staff('starter', [OWN, onClient(mine)]),
      'conversation.start',
      start,
    );
    expect(opened.status).toBe(200);
    expect(opened.body['reply']).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
    expect(model.provider.seen).toEqual([]);
    const refused = await w.as(
      await staff('stranger', [OWN, onClient(other)]),
      'conversation.start',
      start,
    );
    expect({ status: refused.status, code: refused.body['code'] }).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('shows its task and subject to staff on the client, and neither to staff on another', async () => {
    const [mine, other] = [await client(), await client()];
    const { id } = await clientTask(mine);
    const conversation = await about(id);
    const shown = await read(await staff('colleague', [ANY, onClient(mine)]), conversation);
    expect(shown).toMatchObject({ subject: SUBJECT, title: SUBJECT, scope: { kind: 'task', id } });
    const hidden = await read(await staff('elsewhere', [ANY, onClient(other)]), conversation);
    expect(hidden).toMatchObject({ subject: null, title: 'New conversation', scope: null });
    expect(JSON.stringify(hidden)).not.toContain(SUBJECT);
  });
});

describe.skipIf(serverUrl === undefined)('a conversation on a task, by map and by key', () => {
  it('shows a map’s ticket to the map’s reader, and not to a reader of another task', async () => {
    const map = await task({ taskType: 'map' });
    const ticket = await task({ taskType: 'research', parentId: map });
    const conversation = await about(ticket);
    const shown = await read(await staff('map-reader', [ANY, onTask(map)]), conversation);
    expect(shown).toMatchObject({ subject: SUBJECT, scope: { kind: 'task', id: ticket } });
    const hidden = await read(
      await staff('task-reader', [ANY, onTask(await task())]),
      conversation,
    );
    expect(hidden).toMatchObject({ subject: null, scope: null });
  });

  it('keeps a page added by its key for a reader of it; an unknown and an unreadable key are one answer', async () => {
    const mine = await client();
    const [held, unread] = [await clientTask(mine), await clientTask(await client())];
    const person = await staff('page-owner', [OWN, onClient(mine)]);
    const conversationId = await started(w, person, { body: 'Beside a page' });
    const pageAt = async (key: string) => {
      const page = { address: `/task/${key}`, shows: 'the page' };
      const set = await w.as(person, 'conversation.set_scope', { conversationId, page });
      expect(set.status).toBe(200);
      const { lastActivityAt: _at, ...rest } = await read(person, conversationId);
      return rest;
    };
    expect(await pageAt(held.key)).toMatchObject({
      page: { address: `/task/${held.key}`, shows: 'the page' },
    });
    expect(await pageAt(held.key.toLowerCase())).toMatchObject({ page: { shows: 'the page' } });
    const unreadable = await pageAt(unread.key);
    expect(unreadable).toMatchObject({ page: null });
    expect(await pageAt('NO-SUCH-1')).toStrictEqual(unreadable);
  });
});
