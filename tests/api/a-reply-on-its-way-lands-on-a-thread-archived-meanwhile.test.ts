// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A model reply to a question asked before its side-chat thread was archived, kept after the archive committed, lands on the thread and the thread stays archived and off the tab row until its owner brings it back. Judged on a real migrated database through the API, with the exchange paused at the reply's lock.
//
// #2209 C: a reply the model gave to a question asked before its thread was
// archived, kept after the archive committed, still lands on the thread, and
// the thread stays archived. The question was taken while the thread was
// open; archiving keeps everything a thread holds; so its answer is kept
// with it rather than thrown away after the call it cost. The thread stays off
// the tab row until its owner brings it back, the answer there. The exchange
// pauses at the reply's conversation-row read (the keep's lock), the model
// having answered, while the real `conversation.archive` commits.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { latch } from '../support/lock-wait-race.ts';
import { conversationWorld, detail } from './aw-03-fixture.ts';
import { composedWith, localModel } from './aw-03-exchange-fixture.ts';
import { createApiFixture } from './fixture.ts';

/** `database`, pausing once at the reply's conversation-row read until `released` opens. */
function pausing(
  database: Database,
  reached: ReturnType<typeof latch<void>>,
  released: ReturnType<typeof latch<void>>,
): Database {
  let pause = true;
  return {
    log: database.log,
    close: async () => await database.close(),
    withBusiness: async (businessId, run) =>
      await database.withBusiness(
        businessId,
        async (tx) =>
          await run({
            ...tx,
            query: async (sql, values) => {
              if (pause && sql.includes('select body_purged_at from conversations')) {
                pause = false;
                reached.open();
                await released.promise;
              }
              return await tx.query(sql, values);
            },
          }),
      ),
  };
}

/** A conversation world whose exchange pauses once, the model having answered, before the keep. */
async function pausedExchange() {
  const model = await localModel();
  const fixture = await createApiFixture('archived_reply');
  const exchangeDb = connect(fixture.db.appUrl);
  const reached = latch();
  const released = latch();
  const delayed = pausing(exchangeDb, reached, released);
  const w = await conversationWorld({
    fixture,
    api: composedWith(
      fixture,
      async (_database, businessId, presented, asked) =>
        await model.exchange(delayed, businessId, presented, asked),
    ),
  });
  return { model, fixture, exchangeDb, reached, released, w };
}

type Fixture = Awaited<ReturnType<typeof createApiFixture>>;

/** Whether the thread is archived, and its messages' roles in the order kept. */
async function threadOf(fixture: Fixture, conversationId: string) {
  const [after] = await fixture.db.admin.execute<{
    readonly archived: boolean;
    readonly roles: readonly string[];
  }>(
    `select c.archived_at is not null as archived,
            array(select m.role from public.conversation_messages m
                   where m.conversation_id = c.id order by m.created_at, m.id) as roles
       from public.conversations c where c.id = $1`,
    [conversationId],
  );
  return after;
}

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a reply on its way when its thread is archived lands on it, and the thread stays archived',
  async () => {
    const { model, fixture, exchangeDb, reached, released, w } = await pausedExchange();
    const question = `asked before the archive ${randomUUID()}`;
    let opening: ReturnType<typeof w.as> | undefined;
    try {
      opening = w.as(w.owner, 'conversation.start', { body: question });
      await Promise.race([
        reached.promise,
        opening.then(() => {
          throw new Error('the answer completed without reaching the scheduled pause');
        }),
      ]);
      // The model has answered; the reply waits to be kept.
      expect(model.provider.seen).toHaveLength(1);
      const [row] = await fixture.db.admin.execute<{ readonly id: string }>(
        `select conversation_id as id from public.conversation_messages where body = $1`,
        [question],
      );
      const conversationId = String(row?.id);
      const archived = await w.as(w.owner, 'conversation.archive', { conversationId });
      expect(detail(archived)['conversationId']).toBe(conversationId);
      released.open();
      const opened = await opening;
      expect(opened.body['reply']).toMatchObject({ answered: true });
      expect(await threadOf(fixture, conversationId)).toEqual({
        archived: true,
        roles: ['person', 'agent'],
      });
      const tabs = await w.as(w.owner, 'conversation.list', {});
      expect(JSON.stringify(tabs.body)).not.toContain(conversationId);
      const back = await w.as(w.owner, 'conversation.unarchive', { conversationId });
      expect(detail(back)['conversationId']).toBe(conversationId);
      expect(JSON.stringify((await w.as(w.owner, 'conversation.list', {})).body)).toContain(
        conversationId,
      );
    } finally {
      released.open();
      await opening?.catch(() => null);
      await exchangeDb.close();
      await w.drop();
      await model.close();
    }
  },
  180_000,
);
