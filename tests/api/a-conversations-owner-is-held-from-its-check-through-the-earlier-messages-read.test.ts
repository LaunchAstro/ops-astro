// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #1483: contextOf asks the owner again in the earlier-messages read's own statement, so the owner cannot change between the check and the read, and an ownership change committed before the read refuses the former owner
//
// #1483: `contextOf` asks the owner again in the statement that reads the
// earlier messages. An ownership change that tries to commit while the read
// is held either waits for it, or, once committed, refuses the former owner.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { contextOf } from '../../packages/core-commands/src/commands/conversation-context.ts';
import { withSession } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { detail } from './aw-03-fixture.ts';
import { epochWorld, ownerOn, stepped, type EpochWorld } from './conversation-epoch-fixture.ts';

/** The refusal that names nothing: no fields, cites, authors, created tasks or sites (#1666). */
const REFUSED = {
  refused: true,
  fields: [],
  cites: [],
  authors: [],
  created: { snapshot: null, cut: null, sources: [] },
  sites: [],
};

/** The owner's conversation with a canary question answered, and a pending message on it. */
async function ownersPending(c: EpochWorld) {
  const canary = `private-owner-question-${randomUUID()}`;
  const opened = await c.w.as(c.w.owner, 'conversation.start', { body: canary });
  expect(opened.body['reply']).toMatchObject({ answered: true });
  const conversationId = String(detail(opened)['conversationId']);
  const body = 'pending question';
  const pending = await ownerOn(c, c.unanswered, 'conversation.message', {
    operationId: randomUUID(),
    conversationId,
    body,
  });
  return {
    canary,
    asked: { conversationId, messageId: String(detail(pending)['messageId']), body },
  };
}

/** Hand the conversation to the colleague now, or report that its row is held. */
async function handOver(c: EpochWorld, conversationId: string): Promise<boolean> {
  try {
    await c.fixture.db.app.withBusiness(c.fixture.business, async (tx) => {
      await tx.query('select id from conversations where id = $1 for update nowait', [
        conversationId,
      ]);
      await tx.query(
        'update conversations set owner_actor_id = $1, owner_person_id = $2 where id = $3',
        [c.w.colleague.actorId, c.w.colleague.personId, conversationId],
      );
    });
    return true;
  } catch (error) {
    if ((error as { code?: string }).code !== '55P03') throw error;
    return false;
  }
}

/** The owner's `contextOf`, held just before its earlier-message read while ownership is handed over. */
async function readAcrossHandOver(part: string) {
  const c = await epochWorld(part);
  const reader = stepped(c.fixture.db.appUrl, 'select role, body, author from (', 'hold-before');
  let reading: Promise<unknown> | undefined;
  try {
    const { canary, asked } = await ownersPending(c);
    const result = withSession(reader.database, c.fixture.business, c.w.owner.presented, (tx, s) =>
      contextOf(tx, s, asked, null),
    );
    reading = result;
    await reader.reached;
    const changed = await handOver(c, asked.conversationId);
    reader.release();
    return { canary, changed, context: await result };
  } finally {
    reader.release();
    await reading?.catch(() => null);
    await reader.close();
    await c.drop();
  }
}

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'ownership cannot change between the check and the earlier-message read',
  async () => {
    const { canary, changed, context } = await readAcrossHandOver('owner_race_words');
    // A writer either waits for the protected read, or a read after a committed
    // ownership change refuses the former owner before returning any words.
    if (changed) expect(JSON.stringify(context)).not.toContain(canary);
    else expect(JSON.stringify(context)).toContain(canary);
  },
  180_000,
);

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a committed ownership change refuses the former owner',
  async () => {
    const { canary, changed, context } = await readAcrossHandOver('owner_race_refused');
    if (changed) expect(context).toEqual(REFUSED);
    else expect(JSON.stringify(context)).toContain(canary);
  },
  180_000,
);
