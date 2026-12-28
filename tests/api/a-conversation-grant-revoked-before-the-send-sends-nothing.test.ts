// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a conversation grant revoked after the call's row commits is judged again at the send, so the question reaches no provider and the call's row is released
//
// #1509: a person's conversation grant revoked after the call's row commits
// and before custody sends. The send must be judged again at the handoff, as a
// paid send is (#1508): the revoked person's question and page context reach
// no provider, and the call's row is released, never left dispatched.
// The revocation commits inside a custody wrapper that runs it and only then
// passes the dispatch on, so it lands in that window and nowhere else.
// Fresh Postgres, custody's real process and the replay provider on loopback.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { revokeGrant } from '../../packages/core-records/src/index.ts';
import type { Custody } from '../../packages/core-custody/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  CONVERSATION,
  conversationWorld,
  detail,
  type ConversationWorld,
} from './aw-03-fixture.ts';
import { composedWith, localModel, type LocalModel } from './aw-03-exchange-fixture.ts';
import { createApiFixture } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one world, its custody wrapper and the case
describe.skipIf(serverUrl === undefined)('a conversation grant revoked before the send', () => {
  let w: ConversationWorld;
  let model: LocalModel;
  /** Run once, at the next dispatch, before custody is handed it. */
  let atSend: (() => Promise<void>) | undefined;
  const dispatched: string[] = [];

  const around = (custody: Custody): Custody => ({
    ...custody,
    dispatch: async (...args) => {
      const step = atSend;
      atSend = undefined;
      dispatched.push(args[0]);
      await step?.();
      return await custody.dispatch(...args);
    },
  });

  beforeAll(async () => {
    model = await localModel(undefined, around);
    const fixture = await createApiFixture('grant_at_send');
    w = await conversationWorld({ fixture, api: composedWith(fixture, model.exchange) });
  }, 180_000);

  afterAll(async () => {
    await model?.close();
    await w?.drop();
  });

  /** A person with their own conversation grant, and that grant's id. */
  async function person(): Promise<{ member: Member; grant: string }> {
    const { db, business } = w.fixture;
    const member = await enrol(db.app, business, `asker-${randomUUID().slice(0, 8)}`);
    const grant = await db.app.withBusiness(
      business,
      async (tx) => await grantTo(tx, member, 'write', undefined, false, CONVERSATION),
    );
    return { member, grant };
  }

  it('revoked after the call row commits: no provider is sent the question, the row is released', async () => {
    const { db, business } = w.fixture;
    const { member, grant } = await person();
    const opened = await w.as(member, 'conversation.start', { body: 'first question' });
    const conversationId = String(detail(opened)['conversationId']);
    const before = model.provider.seen.length;
    const sentBefore = dispatched.length;
    atSend = async () => {
      await db.app.withBusiness(business, async (tx) => await revokeGrant(tx, grant));
    };
    const canary = `CANARY-${randomUUID()}`;
    const asked = await w.as(member, 'conversation.message', { conversationId, body: canary });
    expect(dispatched.length).toBe(sentBefore + 1);
    const messageId = String(detail(asked)['messageId']);
    expect(model.provider.seen.length).toBe(before);
    expect(asked.body['reply']).toMatchObject({ answered: false });
    const rows = await db.admin.execute<{ readonly state: string }>(
      `select state from public.model_calls where business_id = $1 and conversation_message_id = $2`,
      [business, messageId],
    );
    expect(rows.map((row) => row.state)).toEqual(['released']);
  });
});
