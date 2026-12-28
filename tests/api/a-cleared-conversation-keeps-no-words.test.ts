// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: once a conversation's body has purged, no table holds a word of it, its title, subject or page, and a look for due bodies that fails holds up no wrap-up
//
// What stays of a conversation once its body has purged holds no word of it.
// The wrap-up is never purged, so it copies nothing; the title, the subject and
// the page's label, which a person or a page put into words, go with the body.
// Asked of the whole database: the planted words are looked for in every text
// and json column of every table, so a copy by another road is found too.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  purgeConversation,
  sweepConversations,
  writeWrapUp,
} from '../../packages/core-commands/src/index.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  CODE_REVISION,
  conversationWorld,
  setConversationWindow,
  started,
  type ConversationWorld,
} from './aw-03-fixture.ts';

// oxlint-disable-next-line max-lines-per-function -- one world, and the cases that share it
describe.skipIf(databaseUrlFromEnvironment() === undefined)('a cleared conversation', () => {
  let w: ConversationWorld;

  beforeAll(async () => {
    w = await conversationWorld('nowords');
    await w.fixture.db.app.withBusiness(w.fixture.business, async (tx) => {
      await setConversationWindow(tx, 7);
    });
  }, 120_000);
  afterAll(async () => {
    await w?.drop();
  });

  const messagesOf = async (id: string): Promise<number> =>
    await w.count(
      'select count(*) as n from public.conversation_messages where conversation_id = $1',
      [id],
    );
  /** Every table and column of the product that holds `word`, read as the owner. */
  async function placesOf(word: string): Promise<readonly string[]> {
    const columns = await w.fixture.db.admin.execute<{ at: string; name: string }>(
      `select format('%I.%I', c.table_schema, c.table_name) as at, c.column_name as name
         from information_schema.columns c
         join information_schema.tables t using (table_schema, table_name)
        where c.table_schema in ('public', 'ops') and t.table_type = 'BASE TABLE'
          and c.data_type in ('text', 'jsonb', 'json', 'character varying', 'tsvector', 'ARRAY')
        order by 1, 2`,
    );
    const found: string[] = [];
    for (const { at, name } of columns) {
      // oxlint-disable-next-line no-await-in-loop -- one column after another
      const [row] = await w.fixture.db.admin.execute<{ holds: boolean }>(
        `select exists (select 1 from ${at} where strpos(lower("${name}"::text), lower($1)) > 0) as holds`,
        [word],
      );
      if (row?.holds === true) found.push(`${at}.${name}`);
    }
    return found;
  }

  it('leaves none of its words in any table: not the message, the title, the subject or the page', async () => {
    const word = `canary${randomUUID().replaceAll('-', '')}`;
    const conversationId = await started(w, w.owner, {
      title: `Title ${word}`,
      subject: `Subject ${word}`,
      page: { address: '/clients', shows: `Page ${word}` },
      body: `The first message, ${word}.`,
    });
    await w.age(conversationId, 8);
    const within = w.fixture.db.app.withBusiness.bind(w.fixture.db.app);
    const wrapped = await within(
      w.fixture.business,
      async (tx) => await writeWrapUp(tx, { conversationId, codeRevision: CODE_REVISION }),
    );
    expect(wrapped).toMatchObject({ ok: true, written: true });
    // The control: the search finds the words where they stand, and the wrap-up is not among them.
    expect(await placesOf(word)).toEqual([
      'public.conversation_messages.body',
      'public.conversations.page_shows',
      'public.conversations.subject',
      'public.conversations.title',
    ]);
    const purged = await within(
      w.fixture.business,
      async (tx) => await purgeConversation(tx, { conversationId, operationId: randomUUID() }),
    );
    expect(purged).toMatchObject({ ok: true, replayed: false });
    expect(await placesOf(word)).toEqual([]);
    // It answers at its address still, and no title can be put on it again.
    const read = await w.as(w.owner, 'conversation.read', { conversationId });
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      conversation: { title: 'Cleared conversation', subject: null },
      messages: null,
      wrapUp: { version: 1, request: { quotation: '' } },
    });
    const renamed = await w.as(w.owner, 'conversation.rename', { conversationId, title: word });
    expect(renamed.status).toBeGreaterThanOrEqual(400);
    expect(await placesOf(word)).toEqual([]);
  });

  it('a look for due bodies that fails purges nothing, and the wrap-ups go on', async () => {
    const due = await started(w, w.owner, { body: 'Due and wrapped.' });
    await w.age(due, 8);
    const sweep = async (database: Database) =>
      await sweepConversations(database, {
        businessId: w.fixture.business,
        codeRevision: CODE_REVISION,
      });
    expect((await sweep(w.fixture.db.app)).wrapped).toContain(due);
    const quiet = await started(w, w.owner, { body: 'Quiet since.' });
    await w.age(quiet, 2);
    let asked = 0;
    const report = await sweep({
      ...w.fixture.db.app,
      withBusiness: async (business, run, options) => {
        asked += 1;
        // The first transaction finds the quiet ones, the second the due ones.
        if (asked === 2) throw new Error('made-up: the look ran out of time');
        return await w.fixture.db.app.withBusiness(business, run, options);
      },
    });
    expect(report).toMatchObject({ wrapped: [quiet], purged: [], purgeLookFailed: true });
    const next = await sweep(w.fixture.db.app);
    expect(next.purged).toEqual([due]);
    expect(next).not.toHaveProperty('purgeLookFailed');
  });

  // oxlint-disable-next-line max-lines-per-function -- sixty held, one due, and a look cut short
  it('sixty conversations on open work do not keep a due one from its purge, though no look gets through them', async () => {
    const created = await w.as(w.owner, 'task.create', { fields: { title: 'open for months' } });
    const taskId = (created.body as { recordId: string }).recordId;
    const heldBack: string[] = [];
    for (let n = 0; n < 60; n += 1) {
      const scope = { kind: 'task', id: taskId };
      // oxlint-disable-next-line no-await-in-loop -- one conversation after another
      const id = await started(w, w.owner, { scope, body: `Held by open work ${n}.` });
      // oxlint-disable-next-line no-await-in-loop -- as above
      await w.age(id, 40);
      heldBack.push(id);
    }
    const due = await started(w, w.owner, { body: 'Due, and the youngest of them.' });
    await w.age(due, 31);
    const { app } = w.fixture.db;
    const plain = { businessId: w.fixture.business, codeRevision: CODE_REVISION };
    expect((await sweepConversations(app, { ...plain, purge: false })).wrapped).toContain(due);

    /** A pass whose look for due bodies is cut off after a third of them or so. */
    const cutShort = async () => {
      let transactions = 0;
      return await sweepConversations(
        {
          ...app,
          withBusiness: async (business, run, options) => {
            transactions += 1;
            const look = transactions === 2;
            return await app.withBusiness(
              business,
              async (tx) => {
                if (!look) return await run(tx);
                let asked = 0;
                const query: typeof tx.query = async (text, values) => {
                  asked += 1;
                  if (asked > 80) throw new Error('made-up: out of time');
                  return await tx.query(text, values);
                };
                return await run({ ...tx, query });
              },
              options,
            );
          },
        },
        { ...plain, limit: 5 },
      );
    };
    const first = await cutShort();
    expect(first.purgeLookFailed).toBe(true);
    let passes = 1;
    // One pass in four or so meets it, so sixty that all miss it would be a fault.
    // oxlint-disable-next-line no-await-in-loop -- one pass after another, until it is met
    for (; passes < 60 && (await messagesOf(due)) > 0; passes += 1) await cutShort();
    expect(await messagesOf(due), `after ${passes} passes`).toBe(0);
    const kept = await Promise.all(heldBack.map(async (id) => await messagesOf(id)));
    expect(kept).toEqual(heldBack.map(() => 1));
  }, 120_000);
});
