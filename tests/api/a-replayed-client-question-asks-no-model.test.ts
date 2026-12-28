// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: a refused client question replayed under the same operation id, after the client is cleared or the task is purged, asks no model
//
// #1084 R4B-M1, through the API: a `conversation.message` refused for a
// client's page and sent again with the same operation id, once the client
// is cleared or the task deleted, replays its stored outcome and runs the
// answer step again. The replay must ask no model: the question was written
// about a client's task (owner line 72). The web reuses an operation id when
// it retries a send whose answer was lost, so this is the ordinary retry.
// Fresh Postgres, custody's real process and the replay provider on loopback.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeBusinessSetting } from '../../packages/core-records/src/index.ts';
import { addClient, grantTo } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { conversationWorld, detail, type ConversationWorld } from './aw-03-fixture.ts';
import { composedWith, localModel, type LocalModel } from './aw-03-exchange-fixture.ts';
import { createApiFixture, type Answer } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one world and its two replays
describe.skipIf(serverUrl === undefined)('a client question sent again', () => {
  let w: ConversationWorld;
  let model: LocalModel;

  beforeAll(async () => {
    model = await localModel();
    const fixture = await createApiFixture('replayed_client_question');
    w = await conversationWorld({ fixture, api: composedWith(fixture, model.exchange) });
    await fixture.db.app.withBusiness(fixture.business, async (tx) => {
      await grantTo(tx, w.owner, 'manage');
      await grantTo(tx, w.owner, 'share');
      // Trashed tasks are purged at once.
      const written = await writeBusinessSetting(tx, {
        key: 'retention_window_days',
        owningOperation: 'settings.set_retention_window',
        value: 0,
      });
      expect(written).not.toBeUndefined();
    });
  }, 180_000);

  afterAll(async () => {
    await model?.close();
    await w?.drop();
  });

  /** A task on a client, a conversation on it, and the link answer to clear it with. */
  async function onClientTask(): Promise<{
    taskId: string;
    conversationId: string;
    linked: Answer;
  }> {
    const { db, business } = w.fixture;
    const made = await w.as(w.owner, 'task.create', {
      fields: { title: `Task ${randomUUID()}` },
    });
    const taskId = String(made.body['recordId']);
    const opened = await w.as(w.owner, 'conversation.start', {
      body: 'before any client',
      scope: { kind: 'task', id: taskId },
    });
    const clientId = randomUUID();
    await addClient(db.app, business, clientId, w.owner);
    const linked = await w.as(w.owner, 'task.set_party', {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: made.body['revision'],
      fields: { client: clientId },
    });
    expect(linked.status).toBe(200);
    return { taskId, conversationId: String(detail(opened)['conversationId']), linked };
  }

  it('refused for the client, then sent again once the client is cleared: no model is asked', async () => {
    const { taskId, conversationId, linked } = await onClientTask();
    const send = {
      operationId: randomUUID(),
      conversationId,
      body: `CANARY-${randomUUID()} about the client`,
    };
    const before = model.provider.seen.length;
    const first = await w.as(w.owner, 'conversation.message', send);
    expect(first.status).toBe(200);
    expect(first.body['reply']).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
    expect(model.provider.seen.length).toBe(before);
    const cleared = await w.as(w.owner, 'task.set_party', {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: linked.body['revision'],
      fields: { client: null },
    });
    expect(cleared.status).toBe(200);
    const again = await w.as(w.owner, 'conversation.message', send);
    expect(again.status).toBe(200);
    expect(detail(again)['messageId']).toBe(detail(first)['messageId']);
    expect(model.provider.seen.length).toBe(before);
    expect(again.body['reply']).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
  });
  it('refused for the client, then sent again once the task is purged: no model is asked', async () => {
    const { db, business } = w.fixture;
    const { taskId, conversationId, linked } = await onClientTask();
    const send = {
      operationId: randomUUID(),
      conversationId,
      body: `CANARY-${randomUUID()} about the client`,
    };
    const before = model.provider.seen.length;
    const first = await w.as(w.owner, 'conversation.message', send);
    expect(first.body['reply']).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
    const trashed = await w.as(w.owner, 'task.trash', {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: linked.body['revision'],
    });
    expect(trashed.status).toBe(200);
    await db.admin.execute(
      "update public.records set deleted_at = now() - interval '1 hour' where business_id = $1 and id = $2",
      [business, taskId],
    );
    const purged = await w.as(w.owner, 'task.purge', { operationId: randomUUID() });
    expect(detail(purged)['purgedIds']).toContain(taskId);
    const again = await w.as(w.owner, 'conversation.message', send);
    expect(again.status).toBe(200);
    expect(detail(again)['messageId']).toBe(detail(first)['messageId']);
    expect(model.provider.seen.length).toBe(before);
    expect(again.body['reply']).toMatchObject({ answered: false });
  });
});
