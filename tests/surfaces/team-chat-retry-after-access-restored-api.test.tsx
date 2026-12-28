// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a committed chat send retains its outbox identity through a lost answer and an access-denied replay, then resolves once access returns without posting twice

import { act } from 'react';
import { expect, it } from 'vitest';
import type { TeamConversations } from '../../packages/ui/src/index.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useChatCommands } from '../../apps/web/src/screens/team/chat-commands.ts';
import { useOutboxed } from '../../apps/web/src/screens/team/outbox.ts';
import type { ChatMessageView } from '../../packages/core-wire/src/index.ts';
import { createChatWorld } from '../api/c71-d-world.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { asBrowser } from '../support/sign-in.ts';
import { useChatNotice } from '../../apps/web/src/screens/team/chat-notice.ts';
import { mount } from './mount.tsx';

const ignore = () => {};

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a committed send with a lost answer survives denied replay and posts once after access is restored',
  // eslint-disable-next-line max-lines-per-function -- the real runner, outbox, API and register in one lifecycle
  async () => {
    const chat = await createChatWorld('chatretryaccess');
    const { world } = chat.harness;
    const { mia, ada, db, alpha } = world;
    if (ada.personId === null) throw new Error('The fixture needs a recipient.');
    const recipient = ada.personId;
    let lose = true;
    const sent: { operationId: unknown; status: number }[] = [];
    const fetch = asBrowser(mia.token, async (input, init) => {
      const response = await world.api.fetch(new Request(input, init));
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push({ operationId: body['operationId'], status: response.status });
      if (lose && response.ok) {
        lose = false;
        throw new TypeError('The committed answer was lost.');
      }
      return response;
    });
    const client = new OperationsClient({
      origin: 'http://api.test',
      businessKey: 'alpha',
      signedIn: true,
      fetch,
    });
    let talk: TeamConversations | null = null;
    function Host() {
      const [, begin] = useChatNotice(client, 'alpha:mia:0');
      const run = useChatCommands(client, 'alpha:mia:0', undefined, begin);
      const outboxed = useOutboxed(client, 'alpha:mia:0', null, run);
      talk = outboxed({
        threads: [],
        groups: [],
        onSend: ignore,
        onGroup: ignore,
        onMarkRead: ignore,
      });
      return <p>{talk?.unsent?.[0]?.state ?? 'empty'}</p>;
    }
    const page = await mount(<Host />);
    const words = 'lost answer access restoration canary';
    try {
      await act(async () => {
        talk?.onSend(recipient, words);
        await new Promise((resolve) => {
          setTimeout(resolve, 100);
        });
      });
      await expect.poll(() => page.text()).toBe('unanswered');
      const revoked = await db.admin.execute(
        `update public.grants set revoked_at = greatest(now(), granted_at)
         where business_id = $1 and subject_id = $2 and collection = 'chat'
           and action = 'comment' and revoked_at is null returning id`,
        [alpha, mia.personId],
      );
      expect(revoked).toHaveLength(1);
      const resend = async () => {
        await act(async () => {
          const id = talk?.unsent?.[0]?.id;
          if (id === undefined) throw new Error('The send was not retained.');
          talk?.onResend?.(id);
          await new Promise((resolve) => {
            setTimeout(resolve, 100);
          });
        });
      };
      await resend();
      await expect.poll(() => sent.length).toBe(2);
      expect(sent[1]?.status).toBeGreaterThanOrEqual(400);
      expect(page.text()).toBe('unanswered');
      await db.app.withBusiness(alpha, async (tx) => {
        await grantTo(tx, mia as unknown as Member, 'comment', undefined, false, 'chat');
      });
      await resend();
      await expect.poll(() => page.text()).toBe('empty');
      expect(sent.map((one) => one.status)).toEqual([200, 403, 200]);
      expect(new Set(sent.map((one) => one.operationId)).size).toBe(1);
      const conversations = await chat.as(mia, 'chat.conversations');
      const listed = conversations.body['conversations'] as { conversationId: string }[];
      expect(listed).toHaveLength(1);
      const messages = await chat.as(mia, 'chat.messages', {
        conversationId: listed[0]?.conversationId,
      });
      expect(messages.status, messages.text).toBe(200);
      expect(
        (messages.body['messages'] as ChatMessageView[]).filter((one) => one.body === words),
      ).toHaveLength(1);
    } finally {
      await page.unmount();
      await chat.harness.close();
    }
  },
  180_000,
);
