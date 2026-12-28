// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: a question kept on a client's task stays refused, though no exchange ran then, the client's page added beside another cited task included
/* eslint-disable max-lines -- one database world, and the cases that share it */
//
// Owner line 72 for a question kept on a client's task: it is marked refused
// in the transaction that keeps it, so it asks no model though no exchange
// ran then, a client link committed while it was kept included; and a repeat
// that waited on the page while its twin refused still sees that refusal.
// A question kept by a sender who could not read the page, marked for that
// and not for the client the page had then, stays refused once the read is
// granted again and the client cleared (SEC2-3).
// A question that starts a conversation on one task with another task's page
// added is judged on the page too, and marked for it.
// Through a fresh Postgres and the replay stand-in on loopback, the exchange
// called directly so the test decides when it reads the page.

import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { markRefusedForPage } from '../../packages/core-commands/src/commands/conversation-context.ts';
import { executeCommand } from '../../packages/core-commands/src/index.ts';
import { withSession } from '../../packages/core-records/src/index.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { revokeGrant } from '../../packages/core-records/src/index.ts';
import { addClient, enrol, grantTo } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  CONVERSATION,
  conversationWorld,
  detail,
  type ConversationWorld,
} from './aw-03-fixture.ts';
import { composedWith, localModel, type LocalModel } from './aw-03-exchange-fixture.ts';
import { createApiFixture, type Answer } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one world, its polling and its cases
describe.skipIf(serverUrl === undefined)('a question kept on a client’s task', () => {
  let w: ConversationWorld;
  let model: LocalModel;

  beforeAll(async () => {
    model = await localModel();
    const fixture = await createApiFixture('kept_client_mark');
    w = await conversationWorld({
      fixture,
      api: composedWith(fixture, async () => await Promise.resolve(null)),
    });
  }, 180_000);

  afterAll(async () => {
    await model?.close();
    await w?.drop();
  });

  /** Waits until `n` backends wait on a lock. */
  async function waitingOnLocks(n: number): Promise<void> {
    for (let tries = 0; tries < 400; tries += 1) {
      // eslint-disable-next-line no-await-in-loop -- polling the server
      const found = await w.count(
        `select count(*) as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
        [],
      );
      if (found >= n) return;
      // eslint-disable-next-line no-await-in-loop
      await sleep(25);
    }
    throw new Error(`${String(n)} backends never waited on a lock`);
  }

  /** A task linked to a client, and the owner's share grant to link it. */
  async function clientTask(): Promise<{ taskId: string; linked: Answer }> {
    const { db, business } = w.fixture;
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, w.owner, 'share');
    });
    const clientId = randomUUID();
    await addClient(db.app, business, clientId, w.owner);
    const made = await w.as(w.owner, 'task.create', {
      fields: { title: `Client's ${randomUUID()}` },
    });
    const taskId = String(made.body['recordId']);
    const linked = await w.as(w.owner, 'task.set_party', {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: made.body['revision'],
      fields: { client: clientId },
    });
    expect(linked.status).toBe(200);
    return { taskId, linked };
  }

  const unlink = async (taskId: string, linked: Answer): Promise<void> => {
    const cleared = await w.as(w.owner, 'task.set_party', {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: linked.body['revision'],
      fields: { client: null },
    });
    expect(cleared.status).toBe(200);
  };

  it('kept on a client’s task: a question no exchange answered stays refused once the client is cleared', async () => {
    const { db, business } = w.fixture;
    const { taskId, linked } = await clientTask();
    const opened = await w.as(w.owner, 'conversation.start', {
      body: `CANARY-${randomUUID()} about the client`,
      scope: { kind: 'task', id: taskId },
    });
    const asked = {
      conversationId: String(detail(opened)['conversationId']),
      messageId: String(detail(opened)['messageId']),
    };
    await unlink(taskId, linked);
    const before = model.provider.seen.length;
    const answer = await model.exchange(db.app, business, w.owner.presented, asked);
    expect(answer).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
    expect(model.provider.seen.length).toBe(before);
  });

  it('SEC2-3: a question kept on a client’s task its sender could not read stays refused once the read is back and the client cleared', async () => {
    const { db, business } = w.fixture;
    const { taskId, linked } = await clientTask();
    const person = await enrol(db.app, business, `unseen-${randomUUID().slice(0, 8)}`);
    const read = await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, person, 'write', undefined, false, CONVERSATION);
      return await grantTo(tx, person, 'read', { kind: 'record', id: taskId });
    });
    const opened = await w.as(person, 'conversation.start', {
      body: 'What is this?',
      scope: { kind: 'task', id: taskId },
    });
    const conversationId = String(detail(opened)['conversationId']);
    await db.app.withBusiness(business, async (tx) => await revokeGrant(tx, read));
    const sent = await w.as(person, 'conversation.message', {
      conversationId,
      body: `CANARY-${randomUUID()} asked unseen`,
    });
    const asked = { conversationId, messageId: String(detail(sent)['messageId']) };
    const why = `select refusal_code as code from public.audit_events
      where command = 'model.call_refused' and attempted ->> 'messageId' = $1`;
    const marks = await db.admin.execute<{ readonly code: string }>(why, [asked.messageId]);
    expect(marks.map((mark) => mark.code)).toEqual(['SCOPE_NOT_GRANTED']);
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, person, 'read', { kind: 'record', id: taskId });
    });
    await unlink(taskId, linked);
    const before = model.provider.seen.length;
    const answer = await model.exchange(db.app, business, person.presented, asked);
    expect(answer).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
    expect(model.provider.seen.length).toBe(before);
  });

  it('a repeat that waited on the page while its twin refused and the client was cleared stays refused', async () => {
    const { db, business } = w.fixture;
    const made = await w.as(w.owner, 'task.create', { fields: { title: `Twin ${randomUUID()}` } });
    const taskId = String(made.body['recordId']);
    const opened = await w.as(w.owner, 'conversation.start', {
      body: 'What is this?',
      scope: { kind: 'task', id: taskId },
    });
    const asked = {
      conversationId: String(detail(opened)['conversationId']),
      messageId: String(detail(opened)['messageId']),
    };
    const before = model.provider.seen.length;
    const holder = connect(db.appUrl, { source: 'runtime' });
    const reader = connect(db.appUrl, { source: 'runtime' });
    let replying: Promise<unknown> | undefined;
    try {
      // The holder stands where the twin's refusal and the client's clearing hold the task.
      await holder.withBusiness(business, async (tx) => {
        await tx.query(`select id from records where business_id = $1 and id = $2 for update`, [
          business,
          taskId,
        ]);
        replying = model.exchange(reader, business, w.owner.presented, asked);
        await waitingOnLocks(1);
        await withSession(db.app, business, w.owner.presented, async (twin, session) => {
          await markRefusedForPage(twin, session, asked, 'CLIENT_MODEL_USE_OFF');
        });
      });
      expect(await replying).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
      expect(model.provider.seen.length).toBe(before);
    } finally {
      await replying?.catch(() => null);
      await Promise.allSettled([holder, reader].map(async (one) => await one.close()));
    }
  });

  /** Why the message was marked refused, once per mark. */
  const marksOn = async (messageId: string): Promise<readonly string[]> =>
    (
      await w.fixture.db.admin.execute<{ readonly code: string }>(
        `select refusal_code as code from public.audit_events
          where command = 'model.call_refused' and attempted ->> 'messageId' = $1`,
        [messageId],
      )
    ).map((mark) => mark.code);

  const internalTask = async (title: string): Promise<string> =>
    String(
      (await w.as(w.owner, 'task.create', { fields: { title: `${title} ${randomUUID()}` } })).body[
        'recordId'
      ],
    );

  /** A conversation `who` starts on `cited`, with the page of `added` beside it. */
  async function startedOn(cited: string, added: string, who = w.owner) {
    const opened = await w.as(who, 'conversation.start', {
      body: `CANARY-${randomUUID()} on two tasks`,
      scope: { kind: 'task', id: cited },
      page: { address: `/task/${added}`, shows: 'The added task' },
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    return {
      conversationId: String(detail(opened)['conversationId']),
      messageId: String(detail(opened)['messageId']),
    };
  }

  it('started on an internal task with a client’s page added, is marked when kept and stays refused once the client is cleared', async () => {
    const { db, business } = w.fixture;
    const { taskId, linked } = await clientTask();
    const asked = await startedOn(await internalTask('Cited'), taskId);
    expect(await marksOn(asked.messageId)).toEqual(['CLIENT_MODEL_USE_OFF']);
    await unlink(taskId, linked);
    const before = model.provider.seen.length;
    const answer = await model.exchange(db.app, business, w.owner.presented, asked);
    expect(answer).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
    expect(model.provider.seen.length).toBe(before);
  });

  it('started on a task its sender reads with the page of one they may not, is kept and marked for that', async () => {
    const { db, business } = w.fixture;
    const [cited, added] = [await internalTask('Read'), await internalTask('Unread')];
    const person = await enrol(db.app, business, `half-${randomUUID().slice(0, 8)}`);
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, person, 'write', undefined, false, CONVERSATION);
      await grantTo(tx, person, 'read', { kind: 'record', id: cited });
    });
    const asked = await startedOn(cited, added, person);
    expect(await marksOn(asked.messageId)).toEqual(['SCOPE_NOT_GRANTED']);
  });

  it('started on an internal task with another internal task’s page, is not marked and asks the model', async () => {
    const { db, business } = w.fixture;
    const asked = await startedOn(await internalTask('Cited'), await internalTask('Added'));
    expect(await marksOn(asked.messageId)).toEqual([]);
    const before = model.provider.seen.length;
    await model.exchange(db.app, business, w.owner.presented, asked);
    expect(model.provider.seen.length).toBe(before + 1);
  });

  /** A task in a conversation, and a client the owner may link it to. */
  async function linkable() {
    const { db, business } = w.fixture;
    await db.app.withBusiness(business, async (tx) => {
      await grantTo(tx, w.owner, 'share');
    });
    const made = await w.as(w.owner, 'task.create', {
      fields: { title: `Linked ${randomUUID()}` },
    });
    const taskId = String(made.body['recordId']);
    const opened = await w.as(w.owner, 'conversation.start', {
      body: 'before any client',
      scope: { kind: 'task', id: taskId },
    });
    const clientId = randomUUID();
    await addClient(db.app, business, clientId, w.owner);
    return { made, taskId, conversationId: String(detail(opened)['conversationId']), clientId };
  }

  it('a client link committed while a message is kept marks it: refused once the client is cleared', async () => {
    const { db, business } = w.fixture;
    const { made, taskId, conversationId, clientId } = await linkable();
    // The holder stands where `task.set_party` takes the task's row lock: the
    // link waits behind it, and the message's keep waits behind the link.
    const holder = connect(db.appUrl, { source: 'runtime' });
    // The keep on its own connection, so it waits on the row and not on the API's pool.
    const keeper = connect(db.appUrl, { source: 'runtime' });
    let linking: Promise<Answer> | undefined;
    let keeping: Promise<unknown> | undefined;
    try {
      await holder.withBusiness(business, async (tx) => {
        await tx.query(`select id from records where business_id = $1 and id = $2 for update`, [
          business,
          taskId,
        ]);
        linking = w.as(w.owner, 'task.set_party', {
          operationId: randomUUID(),
          recordId: taskId,
          expectedRevision: made.body['revision'],
          fields: { client: clientId },
        });
        await waitingOnLocks(1);
        keeping = executeCommand(keeper, business, w.owner.presented, 'api', {
          command: 'conversation.message',
          operationId: randomUUID(),
          conversationId,
          body: `CANARY-${randomUUID()} about the client`,
        });
        await waitingOnLocks(2);
      });
      const linked = (await linking) as Answer;
      expect(linked.status).toBe(200);
      const kept = (await keeping) as { readonly detail: Record<string, unknown> };
      await unlink(taskId, linked);
      const asked = { conversationId, messageId: String(kept.detail['messageId']) };
      const before = model.provider.seen.length;
      const answer = await model.exchange(db.app, business, w.owner.presented, asked);
      expect(answer).toMatchObject({ answered: false, code: 'CLIENT_MODEL_USE_OFF' });
      expect(model.provider.seen.length).toBe(before);
    } finally {
      await linking?.catch(() => null);
      await keeping?.catch(() => null);
      await Promise.allSettled([holder, keeper].map(async (one) => await one.close()));
    }
  });
});
