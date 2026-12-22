// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { pathTo } from '../../apps/web/src/routes.ts';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { ChatRail } from '../../apps/web/src/screens/team/chat-rail.tsx';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { mount } from '../surfaces/mount.tsx';
import { NO, settle, until } from '../surfaces/team-chat-command-fixture.tsx';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';

const grantKey = 'alpha:me';
const room = `${pathTo('agency:chat')}?conversation=${GROUP}`;
const unavailable = { unavailable: true, because: 'Temporarily offline.' } as const;

afterEach(() => {
  vi.restoreAllMocks();
});

it('a Team link opens the requested group when another history is unavailable', async () => {
  const { client } = server();
  const read = client.read.bind(client);
  let failedDirect = false;
  let readyGroup = false;
  vi.spyOn(client, 'read').mockImplementation(async (name, body) => {
    if (name === 'chat.messages' && body['conversationId'] === DIRECT) {
      failedDirect = true;
      return unavailable;
    }
    const answer = await read(name, body);
    if (name === 'chat.messages' && body['conversationId'] === GROUP)
      readyGroup = 'value' in answer;
    return answer;
  });
  const address = `${pathTo('agency:team')}?conversation=${GROUP}`;
  const m = await mount(
    <ChatListProvider client={client} grantKey={grantKey}>
      <TeamScreen client={client} grantKey={grantKey} address={address} storage={null} />
    </ChatListProvider>,
  );
  await until(() => readyGroup && m.find('[data-person="p-bo"]') !== null);
  expect(failedDirect).toBe(true);
  expect({
    message: m.find('.tmc__conv')?.textContent?.includes('words g1'),
    composer: m.find('[aria-label="Message Shoot crew"]') !== null,
  }).toEqual({ message: true, composer: true });
});

it('a failed name lookup leaves joined channels and Browse available without naming a direct', async () => {
  const { client, chats, reads } = server();
  const channel = chats[GROUP];
  if (!channel) throw new Error('Missing channel fixture');
  channel.view = { ...channel.view, kind: 'channel', name: 'launch-crew' };
  const read = client.read.bind(client);
  let namesUnavailable = false;
  vi.spyOn(client, 'read').mockImplementation((name, body) => {
    if (name !== 'team.list') return read(name, body);
    namesUnavailable = true;
    return Promise.resolve(unavailable);
  });
  const m = await mount(
    <ChatListProvider client={client} grantKey={grantKey}>
      <ChatRail client={client} grantKey={grantKey} here={room} navigate={() => {}} />
    </ChatListProvider>,
  );
  await until(() => namesUnavailable);
  expect(reads).toEqual(['conversations']);
  expect(m.host.innerHTML).not.toMatch(/\b(?:p-bo|Bo Reyes|p-me|Ana Bell)\b/u);
  const joined = m.find(`a[href="${room}"]`);
  expect({
    channel: joined?.textContent?.includes('launch-crew'),
    unread: joined?.querySelector('[title="1 unread"]')?.textContent,
    browse: m.find('a[href="/chat?browse=channels"]')?.textContent,
  }).toEqual({ channel: true, unread: '1', browse: 'Browse channels' });
});

type Client = ReturnType<typeof server>['client'];
function chatPage(client: Client) {
  return (
    <ChatScreen
      client={client}
      grantKey={grantKey}
      storage={null}
      address={room}
      navigate={() => {}}
    />
  );
}

function page(client: Client) {
  return (
    <ChatListProvider client={client} grantKey={grantKey}>
      {chatPage(client)}
    </ChatListProvider>
  );
}

function pause() {
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release: () => release?.() };
}

for (const operation of ['chat.conversations', 'chat.messages'] as const) {
  it(`shows pending then outage for ${operation} and retries only on request`, async () => {
    const { client } = server();
    const read = client.read.bind(client);
    const gate = pause();
    let calls = 0;
    vi.spyOn(client, 'read').mockImplementation(async (name, body) => {
      if (name === operation && (name !== 'chat.messages' || body['conversationId'] === GROUP)) {
        calls += 1;
        if (calls === 1) {
          await gate.pending;
          return unavailable;
        }
      }
      return read(name, body);
    });
    const m = await mount(page(client));
    await until(() => calls === 1 && !m.text().includes('Loading the team'));
    expect(m.text()).toContain('Loading the conversation');
    expect(m.text()).not.toContain('not available');
    await act(() => gate.release());
    await m.render(page(client));
    await settle();
    expect(calls).toBe(1);
    expect(m.find('[data-outcome="unavailable"]')?.textContent).toContain('Try again');
    await m.click('[data-outcome="unavailable"] button');
    await until(() => m.find('textarea') !== null);
    expect(m.text()).toContain('words g1');
    expect(calls).toBe(2);
  });

  it(`withdraws on explicit ${operation} refusal without retry`, async () => {
    const { client } = server();
    const read = client.read.bind(client);
    vi.spyOn(client, 'read').mockImplementation((name, body) =>
      name === operation ? Promise.resolve(NO) : read(name, body),
    );
    const m = await mount(page(client));
    await until(() => m.text().includes('This conversation is not available.'));
    await settle();
    expect(m.find('textarea')).toBeNull();
    expect(m.text()).not.toContain('Try again');
  });
}

it('holds the same draft through an unavailable history refresh and drops it on refusal', async () => {
  const api = server();
  const m = await mount(page(api.client));
  await until(() => m.find('textarea') !== null);
  const composer = m.find('textarea');
  await m.type('textarea', 'Still typing');
  const read = vi.spyOn(api.client, 'read').mockResolvedValueOnce(unavailable);
  await act(() => api.send('invalidate', `conversation:${GROUP}`));
  await until(() => read.mock.calls.length > 0);
  expect(m.find('textarea')).toBe(composer);
  expect(composer).toHaveProperty('value', 'Still typing');
  read.mockResolvedValueOnce(NO);
  await act(() => api.send('invalidate', `conversation:${GROUP}`));
  await until(() => m.find('textarea') === null);
  expect(m.text()).not.toContain('words g1');
});

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});

it('recovers names on request without reading histories and shares them with Chat', async () => {
  const { client, reads } = server();
  const read = client.read.bind(client);
  let names = 0;
  vi.spyOn(client, 'read').mockImplementation((name, body) => {
    if (name === 'team.list' && ++names === 1) return Promise.resolve(unavailable);
    return read(name, body);
  });
  const frame = (open: boolean) => (
    <ChatListProvider client={client} grantKey={grantKey}>
      <ChatRail client={client} grantKey={grantKey} here={room} navigate={() => {}} />
      {open ? chatPage(client) : null}
    </ChatListProvider>
  );
  const m = await mount(frame(false));
  await until(() => names === 1);
  await m.render(frame(false));
  expect(names).toBe(1);
  await m.click('.chat-rail button[aria-label="Retry teammate names"]');
  await until(() => m.text().includes('Bo Reyes'));
  expect(reads).toEqual(['conversations']);
  await m.render(frame(true));
  await until(() => m.find('textarea') !== null);
  expect(names).toBe(2);
});

it('keeps the full long conversation name on the narrow title', async () => {
  const { client, chats } = server();
  const group = chats[GROUP];
  if (!group) throw new Error('Missing group fixture');
  const title = 'Studio'.repeat(24);
  group.view['name'] = title;
  const m = await mount(page(client));
  await until(() => m.find('.chead__name') !== null);
  expect(m.find('.chead__name')?.textContent).toBe(title);
  expect(m.find('.chead__name [title]')?.getAttribute('title')).toBe(title);
});

it('keeps Away focus and draft when the first unread recovers, then clears them for another reader', async () => {
  const { client, sent } = server();
  const read = client.read.bind(client);
  let failures = 0;
  vi.spyOn(client, 'read').mockImplementation((name, body) => {
    if (name === 'chat.messages' && body['conversationId'] === DIRECT && ++failures === 1)
      return Promise.resolve(unavailable);
    return read(name, body);
  });
  const m = await mount(<TeamScreen client={client} grantKey={grantKey} />);
  await until(
    () => m.find('[data-outcome="unavailable"] button') !== null && m.find('.tmc__set') !== null,
  );
  expect(m.text()).toContain('Try again');
  await m.click('.tmc__set');
  const field = 'input[name="reason"]';
  const reason = m.host.querySelector<HTMLInputElement>(field);
  reason?.focus();
  await m.type(field, 'At lunch');
  await m.click('[data-outcome="unavailable"] button');
  await until(() => m.find('.tmc__conv [data-message="m1"]') !== null);
  expect(m.host.querySelector(field)).toBe(reason);
  expect(reason?.value).toBe('At lunch');
  expect(document.activeElement).toBe(reason);
  expect(sent).toHaveLength(0);
  await m.render(<TeamScreen client={client} grantKey="alpha:other" />);
  expect(m.host.querySelector(field)).toBeNull();
  await until(() => m.find('.tmc__set') !== null);
  await m.click('.tmc__set');
  expect(m.host.querySelector(field)).toHaveProperty('value', '');
});

it('withdraws the previous draft and history when a new membership cannot read messages', async () => {
  const api = server();
  const m = await mount(page(api.client));
  await until(() => m.find('textarea') !== null);
  await m.type('textarea', 'Previous draft');
  const group = api.chats[GROUP];
  if (!group) throw new Error('Missing group fixture');
  group.view['joinedAt'] = '2026-10-02T00:00:00Z';
  const read = api.client.read.bind(api.client);
  vi.spyOn(api.client, 'read').mockImplementation((name, body) =>
    name === 'chat.messages' ? Promise.resolve(unavailable) : read(name, body),
  );
  await act(() => api.send('resync', 'board'));
  await until(() => m.find('[data-outcome="unavailable"]') !== null);
  expect(m.find('textarea')).toBeNull();
  expect(m.text()).not.toContain('words g1');
});

it('hides departed rooms and withdraws the rail when the directory refuses a retry', async () => {
  const { client, chats, reads } = server();
  const group = chats[GROUP];
  if (!group) throw new Error('Missing group fixture');
  group.view['members'] = [];
  const read = client.read.bind(client);
  let names = 0;
  vi.spyOn(client, 'read').mockImplementation((name, body) =>
    name === 'team.list' ? Promise.resolve(++names === 1 ? unavailable : NO) : read(name, body),
  );
  const m = await mount(
    <ChatListProvider client={client} grantKey={grantKey}>
      <ChatRail client={client} grantKey={grantKey} here={room} navigate={() => {}} />
    </ChatListProvider>,
  );
  const retry = '.chat-rail button[aria-label="Retry teammate names"]';
  await until(() => m.host.querySelector(retry) !== null);
  expect(m.find(`a[href="${room}"]`)).toBeNull();
  await m.click(retry);
  expect(m.find('.chat-rail')).toBeNull();
  expect(reads).toEqual(['conversations']);
});

it('shows a temporary outage when Team cannot open the first unread history', async () => {
  const { client } = server();
  const read = client.read.bind(client);
  vi.spyOn(client, 'read').mockImplementation((name, body) =>
    name === 'chat.messages' && body['conversationId'] === DIRECT
      ? Promise.resolve(unavailable)
      : read(name, body),
  );
  const m = await mount(<TeamScreen client={client} grantKey={grantKey} />);
  await until(() => m.find('[data-person="p-bo"]') !== null);
  await settle();
  expect(m.text()).toContain('Try again');
});
