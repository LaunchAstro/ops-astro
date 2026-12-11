// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { ChatListProvider, useChatList } from '../../apps/web/src/screens/team/chat-list.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { ChatConversationsResult } from '../../packages/core-wire/src/index.ts';
import { mount, settle } from '../surfaces/mount.tsx';

const LIST: ChatConversationsResult = {
  ok: true,
  conversations: [
    {
      conversationId: 'conversation-a',
      kind: 'group',
      name: 'Owned conversation',
      members: ['reader'],
      joinedAt: null,
      lastRead: null,
      lastMessageAt: null,
      unread: 0,
      canManage: false,
    },
  ],
};
const DENIED = { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] } as const;
const json = (value: unknown, status = 200) => Response.json(value, { status });

function heldResponse() {
  let give: ((response: Response) => void) | undefined;
  const promise = new Promise<Response>((resolve) => {
    give = resolve;
  });
  return { promise, resolve: (response: Response) => give?.(response) };
}

function server(...answers: readonly (Response | Promise<Response>)[]) {
  let index = 0;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url) => {
      if (String(url).includes('/live?')) return new Response(null, { status: 503 });
      if (!String(url).endsWith('/chat/conversations')) throw new Error(`Unexpected read ${url}`);
      const answer = answers[index++];
      if (answer === undefined) throw new Error('No conversation answer supplied');
      return await answer;
    },
  });
  return client;
}

function Probe() {
  const read = useChatList();
  if (read === null) throw new Error('Missing conversation provider');
  return (
    <>
      <output>{JSON.stringify(read.listed)}</output>
      <button onClick={read.reload}>Reload</button>
      <button onClick={() => read.land(DENIED)}>Deny</button>
    </>
  );
}

function Frame({
  client,
  grantKey = 'alpha:reader',
}: {
  readonly client: OperationsClient;
  readonly grantKey?: string;
}) {
  return (
    <ChatListProvider client={client} grantKey={grantKey}>
      <Probe />
    </ChatListProvider>
  );
}

const shown = (view: Awaited<ReturnType<typeof mount>>) => view.find('output')?.textContent;
const listed = JSON.stringify(LIST.conversations);

describe('the shared conversation list boundary', () => {
  it.each([{}, { conversations: null }, { conversations: {} }, null])(
    'withdraws malformed successful lists and their loading.previous: %j',
    async (bad) => {
      const pending = heldResponse();
      const client = server(json(LIST), json(bad), pending.promise);
      const view = await mount(<Frame client={client} />);
      expect(shown(view)).toBe(listed);
      await view.click('button');
      expect(shown(view)).toBe('"none"');
      await view.click('button');
      expect(shown(view)).toBe('"none"');
      await act(() => pending.resolve(json({ ok: true, conversations: [] })));
      expect(shown(view)).toBe('[]');
    },
  );

  it('retains only the same owner list through an outage and its next pending read', async () => {
    const pending = heldResponse();
    const client = server(json(LIST), new Response(null, { status: 503 }), pending.promise);
    const view = await mount(<Frame client={client} />);
    expect(shown(view)).toBe(listed);
    await view.click('button');
    expect(shown(view)).toBe(listed);
    await view.click('button');
    expect(shown(view)).toBe(listed);
    await act(() => pending.resolve(json({ ok: true, conversations: [] })));
    expect(shown(view)).toBe('[]');
  });
});

describe('the shared conversation list denial and ownership floor', () => {
  it('a denial withdraws a list and the older success cannot restore it', async () => {
    const old = heldResponse();
    const next = heldResponse();
    const client = server(json(LIST), old.promise, next.promise);
    const view = await mount(<Frame client={client} />);
    await view.click('button');
    await view.click('button:nth-of-type(2)');
    expect(shown(view)).toBe('"none"');
    await act(() => old.resolve(json(LIST)));
    expect(shown(view)).toBe('"none"');
    await view.click('button');
    expect(shown(view)).toBe('"none"');
    await act(() => next.resolve(json({ ok: true, conversations: [] })));
    expect(shown(view)).toBe('[]');
  });
});

describe('the shared conversation list superseded refusal', () => {
  it.each([false, true])('withdraws across unrelated renders, batched=%s', async (batched) => {
    const old = heldResponse();
    const newer = heldResponse();
    const client = server(json(LIST), old.promise, newer.promise, json(LIST));
    const view = await mount(<Frame client={client} />);
    await view.click('button');
    await view.click('button');
    await act(() => {
      newer.resolve(json(LIST));
      if (batched) old.resolve(json(DENIED, 403));
    });
    if (!batched) {
      expect(shown(view)).toBe(listed);
      await act(() => old.resolve(json(DENIED, 403)));
    }
    expect(shown(view)).toBe('"none"');
    await view.render(<Frame client={client} />);
    expect(shown(view)).toBe('"none"');
    await view.click('button');
    expect(shown(view)).toBe(listed);
  });
});

describe('the shared conversation list owner', () => {
  it.each(['client', 'grant'] as const)(
    'never carries another %s owner into denial',
    async (kind) => {
      const old = heldResponse();
      const client = server(json(LIST), old.promise, json(DENIED, 403));
      const next = kind === 'client' ? server(json(DENIED, 403)) : client;
      const view = await mount(<Frame client={client} />);
      expect(shown(view)).toBe(listed);
      await view.click('button');
      await view.render(
        <Frame client={next} grantKey={kind === 'grant' ? 'bravo:reader' : 'alpha:reader'} />,
      );
      expect(shown(view)).toBe('"none"');
      await act(() => old.resolve(json(LIST)));
      await settle();
      expect(shown(view)).toBe('"none"');
    },
  );
});
