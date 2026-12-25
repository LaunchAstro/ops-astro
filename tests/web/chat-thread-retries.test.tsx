// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ChatOutbox, useChatOutbox } from '../../apps/web/src/screens/team/outbox.ts';
import { messageAddress, threadAddress } from '../../apps/web/src/screens/team/chat-links.ts';
import { GROUP, server } from '../surfaces/team-chat-stand-in.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { mount } from '../surfaces/mount.tsx';
import type { StorageLike } from '../../apps/web/src/session/storage-slot.ts';
const kept = (): StorageLike => {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
};
function Form({
  client,
  storage,
  owner = 'alpha:me:0',
}: {
  client: OperationsClient;
  storage: StorageLike;
  owner?: string;
}) {
  const outbox = useChatOutbox(client, owner, storage, (name, body, options) =>
    client.mutate(name, body, options),
  );
  return (
    <>
      <button onClick={() => outbox.onSend('group', 'conversation', 'Held reply', [], 'root')}>
        Send
      </button>
      {outbox.unsent.map((entry) => (
        <button key={entry.id} data-retry onClick={() => outbox.onResend(entry.id)}>
          {entry.parentId}:{entry.state}
        </button>
      ))}
    </>
  );
}
it('a reply reload retains its parent and operation id, and another reader cannot inherit it', async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return await Promise.reject(new Error('Connection lost'));
    },
  });
  const storage = kept();
  const first = await mount(<Form client={client} storage={storage} />);
  await first.click('button');
  await expect.poll(() => first.text()).toContain('root:unanswered');
  await first.unmount();
  const again = await mount(<Form client={client} storage={storage} />);
  await again.click('[data-retry]');
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[1]?.['parentId']).toBe('root');
  await again.render(<Form client={client} storage={storage} owner="alpha:other:0" />);
  expect(again.find('[data-retry]')).toBeNull();
});
it('reply links carry the conversation, root and reply; closing keeps the conversation only', () => {
  const message = {
    id: 'reply',
    parentId: 'root',
    authorId: 'me',
    author: 'Me',
    body: 'Reply',
    at: '',
  };
  const link = messageAddress('https://example.test', 'conversation', message);
  expect(link).toBe('https://example.test/chat?conversation=conversation&thread=root#reply');
  expect(threadAddress(new URL(link), null)).toBe('/chat?conversation=conversation');
});

it('a malformed stored mention list is never submitted on retry', () => {
  const storage = kept();
  storage.setItem(
    'ops-astro.chat-unsent',
    JSON.stringify({
      version: 1,
      owner: 'alpha:me:0',
      entries: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          to: GROUP,
          kind: 'group',
          body: 'hello',
          state: 'unanswered',
          mentions: [7],
        },
      ],
    }),
  );
  expect(new ChatOutbox('alpha:me:0', storage).snapshot()).toEqual([]);
});

async function settleChat(ready: () => boolean, deadline = Date.now() + 1000): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  });
  if (!ready() && Date.now() < deadline) return settleChat(ready, deadline);
}

async function pendingReply(
  body: string,
  state: 'refused' | 'unanswered',
  mentionRanges?: unknown,
) {
  HTMLElement.prototype.scrollIntoView = () => {};
  const s = server();
  const storage = kept();
  const grantKey = 'alpha:me:0';
  const id = s.client.newOperationId();
  const entry = {
    id,
    kind: 'group',
    to: GROUP,
    body,
    parentId: 'g1',
    mentions: ['p-bo'],
    state,
    mentionRanges,
  };
  storage.setItem(
    'ops-astro.chat-unsent',
    JSON.stringify({ version: 1, owner: grantKey, entries: [entry] }),
  );
  const m = await mount(
    <ChatScreen
      client={s.client}
      storage={storage}
      grantKey={grantKey}
      address={`/chat?conversation=${GROUP}&thread=g1`}
      navigate={() => {}}
    />,
  );
  const sends = () => s.sent.filter((one) => one.at.startsWith('/chat/send_'));
  await settleChat(() => m.find('[data-unsent-words]') !== null);
  expect(m.find('[data-unsent-words]')?.textContent).toBe(body);
  expect(sends()).toEqual([]);
  return { m, s, id, sends, storage, grantKey };
}

const twice = '@Bo Reyes and @Bo Reyes';
it.each([
  { scenario: 'old unique pick', body: '@Bo Reyes', ranges: undefined, expected: ['p-bo'] },
  { scenario: 'old ambiguous pick', body: twice, ranges: undefined, expected: [] },
  {
    scenario: 'invalid offsets',
    body: '@Bo Reyes',
    ranges: [{ id: 'p-bo', start: -9, end: 9 }],
    expected: [],
  },
  { scenario: 'malformed range list', body: '@Bo Reyes', ranges: [null], expected: [] },
  {
    scenario: 'stale text',
    body: '@Cy Tran and @Bo Reyes',
    ranges: [{ id: 'p-bo', start: 0, end: 8 }],
    expected: [],
  },
  {
    scenario: 'unselected person',
    body: '@Cy Tran',
    ranges: [{ id: 'p-cy', start: 0, end: 8 }],
    expected: [],
  },
])('editing a saved reply with $scenario', async ({ body, ranges, expected }) => {
  const { m, s, id, sends } = await pendingReply(body, 'refused', ranges);
  await m.click('.chat-thread [data-unsent-edit]');
  const corrected = body + ' today';
  await m.type('.chat-thread textarea', corrected);
  await m.click('.chat-thread button[type="submit"]');
  await settleChat(() => sends().length > 0);
  expect(sends()).toHaveLength(1);
  expect(sends()[0]?.body).toEqual({
    conversationId: GROUP,
    parentId: 'g1',
    body: corrected,
    mentions: expected,
    operationId: expect.any(String),
  });
  expect(sends()[0]?.body['operationId']).not.toBe(id);
  expect([...s.posted.values()]).toEqual([corrected]);
});

it('an old unanswered reply with identical names retries the original recipient and operation', async () => {
  const { m, id, sends } = await pendingReply(twice, 'unanswered');
  await m.click('[data-unsent-resend]');
  await settleChat(() => sends().length > 0);
  expect(sends()).toEqual([
    {
      at: '/chat/send_group',
      body: {
        conversationId: GROUP,
        parentId: 'g1',
        body: twice,
        mentions: ['p-bo'],
        operationId: id,
      },
    },
  ]);
});

it('two picks of one person keep both trimmed ranges but send one recipient ID', async () => {
  const { m, s, sends, storage, grantKey } = await pendingReply('Draft', 'refused');
  await m.click('.chat-thread [data-unsent-edit]');
  await m.type('.chat-thread textarea', '  @Bo');
  await m.click('.chat-thread [role="option"]');
  await m.type('.chat-thread textarea', '  @Bo Reyes and @Bo');
  await m.click('.chat-thread [role="option"]');
  s.state.refuse = { refused: true, code: 'FIELD_VALUE_INVALID', names: ['body'], fixes: [] };
  await m.click('.chat-thread button[type="submit"]');
  await settleChat(() => m.find('[data-unsent-edit]') !== null);
  expect(sends()).toEqual([
    {
      at: '/chat/send_group',
      body: {
        conversationId: GROUP,
        parentId: 'g1',
        body: twice,
        mentions: ['p-bo'],
        operationId: expect.any(String),
      },
    },
  ]);
  await m.unmount();
  expect(new ChatOutbox(grantKey, storage).snapshot()).toMatchObject([
    {
      state: 'refused',
      body: twice,
      mentions: ['p-bo'],
      mentionRanges: [
        { id: 'p-bo', start: 0, end: 9 },
        { id: 'p-bo', start: 14, end: 23 },
      ],
    },
  ]);
});
