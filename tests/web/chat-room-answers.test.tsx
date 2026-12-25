// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Shell } from '../../packages/ui/src/index.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { ChatRail } from '../../apps/web/src/screens/team/chat-rail.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';

type Client = ReturnType<typeof server>['client'];
type Answer = Awaited<ReturnType<Client['mutate']>>;

function Rooms({ client }: { client: Client }) {
  const [address, navigate] = useState(`/chat?conversation=${GROUP}`);
  const shared = { client, grantKey: 'alpha:me', navigate };
  return (
    <ChatListProvider client={client} grantKey={shared.grantKey}>
      <Shell
        face="agency"
        rail={[]}
        here={address}
        title="Chat"
        build={null}
        dock={null}
        railExtra={<ChatRail {...shared} here={address} />}
        onNavigate={navigate}
      >
        <ChatScreen {...shared} storage={null} address={address} />
      </Shell>
    </ChatListProvider>
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function tick() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40);
  });
}

async function openRoom(channel = false) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const s = server();
  // Mark both rooms read so no implicit read marker competes with the one write.
  for (const { view } of Object.values(s.chats)) {
    view['lastRead'] = view['lastMessageAt'];
    view['unread'] = 0;
  }
  const group = s.chats[GROUP]?.view;
  if (!group) throw new Error('Missing group');
  if (channel) Object.assign(group, { kind: 'channel', canManage: true, about: 'Original' });
  let reply: ((answer: Answer) => void) | undefined;
  const pending = new Promise<Answer>((resolve) => {
    reply = resolve;
  });
  const writes = vi.spyOn(s.client, 'mutate').mockReturnValueOnce(pending);
  const m = await mount(<Rooms client={s.client} />);
  // Flush the stand-in's initial list, then the dependent history and names.
  await tick();
  await tick();
  await tick();
  expect(m.find('[data-message="g1"]')).not.toBeNull();
  const finish = async (answer: Answer) => {
    await act(async () => {
      if (!reply) throw new Error('Missing request');
      reply(answer);
      await pending;
    });
    await tick();
  };
  return { m, group, writes, finish, s };
}

const add = '[aria-label="Add reaction"]';
const refused = (field: string): Answer => ({
  refused: true,
  code: 'FIELD_VALUE_INVALID',
  names: [field],
  fixes: [],
});

async function react() {
  const room = await openRoom();
  const { m, writes } = room;
  await m.click(add);
  await m.click('[aria-label="Heart"]');
  expect(writes.mock.calls[0]?.slice(0, 2)).toMatchObject([
    'chat.react',
    { messageId: 'g1', present: true },
  ]);
  expect(m.host.querySelector(add)).toHaveProperty('disabled', true);
  expect(m.find('[role="alert"]')).toBeNull();
  return room;
}

it('shows a delayed reaction refusal in the room that requested it', async () => {
  const { m, finish, writes } = await react();
  await finish(refused('emoji'));
  expect(m.host.querySelector(add)).toHaveProperty('disabled', false);
  expect(m.find('[role="alert"]')?.textContent).toContain('FIELD_VALUE_INVALID');
  expect(writes).toHaveBeenCalledTimes(1);
});

it('lets the next room react without showing the previous room’s refusal', async () => {
  const { m, finish, writes } = await react();
  await m.click(`.chat-rail a[href$="${DIRECT}"]`);
  await tick();
  const other = `[data-message="m2"] ${add}`;
  expect(m.host.querySelector(other)).not.toBeNull();
  expect(m.find('[data-message="g1"]')).toBeNull();
  await m.type('.chat-main textarea', 'Direct draft');
  const blocked = m.host.querySelector(other)?.hasAttribute('disabled');
  await finish(refused('emoji'));
  expect(writes).toHaveBeenCalledTimes(1);
  expect(m.find('.chat-main textarea')).toHaveProperty('value', 'Direct draft');
  expect(m.host.querySelector(other)).toHaveProperty('disabled', false);
  expect({ blocked, alert: m.find('[role="alert"]')?.textContent ?? null }).toEqual({
    blocked: false,
    alert: null,
  });
});

async function press(m: Mounted, label: string) {
  const button = [...m.host.querySelectorAll('button')].find((one) => one.textContent === label);
  if (!button || button.disabled) throw new Error(`Cannot press ${label}`);
  await act(() => {
    button.click();
  });
}

it('keeps a reopened channel description editable when the old save succeeds', async () => {
  const { m, group, writes, finish } = await openRoom(true);
  await press(m, 'Edit description');
  await m.type(field, 'Saved description');
  await press(m, 'Save');
  expect(writes.mock.calls[0]?.slice(0, 2)).toEqual([
    'chat.rename_group',
    { conversationId: GROUP, about: 'Saved description' },
  ]);
  expect(m.host.querySelector(field)).toHaveProperty('disabled', true);
  await press(m, 'Cancel');
  expect(m.host.querySelector(field)).toBeNull();
  await press(m, 'Edit description');
  const next = m.host.querySelector<HTMLTextAreaElement>(field);
  expect(next?.value).toBe('Original');
  const blocked = next?.disabled;
  if (!blocked) await m.type(field, 'Next description');
  group['about'] = 'Saved description';
  await finish({ ok: true, value: { recordId: GROUP, revision: 1 } });
  expect(m.find('.intro__about')?.textContent).toBe('Saved description');
  expect(writes).toHaveBeenCalledTimes(1);
  const current = m.host.querySelector<HTMLTextAreaElement>(field);
  expect({ blocked, open: current !== null, draft: current?.value ?? null }).toEqual({
    blocked: false,
    open: true,
    draft: 'Next description',
  });
});

const saved: Answer = { ok: true, value: { recordId: GROUP, revision: 1 } };
const field = 'dialog[open] textarea';

async function cancelSave() {
  const room = await openRoom(true);
  await press(room.m, 'Edit description');
  await room.m.type(field, 'First');
  await press(room.m, 'Save');
  await press(room.m, 'Cancel');
  expect(room.m.host.querySelector(field)).toBeNull();
  return room;
}

it.each([true, false])('keeps a cancelled editor closed after success=%s', async (success) => {
  const { m, finish, group, writes } = await cancelSave();
  if (success) group['about'] = 'First';
  await finish(success ? saved : refused('about'));
  expect(m.host.querySelector(field)).toBeNull();
  expect(m.find('.intro__about')?.textContent).toBe(success ? 'First' : 'Original');
  await press(m, 'Edit description');
  expect(m.host.querySelector(field)).toHaveProperty('value', success ? 'First' : 'Original');
  expect(m.find('[role="alert"]')).toBeNull();
  expect(writes).toHaveBeenCalledTimes(1);
});

it.each([true, false])(
  'keeps the newer refusal and retry ID after old success=%s',
  async (success) => {
    const { m, finish, group, writes } = await cancelSave();
    await press(m, 'Edit description');
    await m.type(field, 'Second');
    writes.mockResolvedValueOnce({ unavailable: true, because: 'Second unanswered' });
    await press(m, 'Save');
    if (success) group['about'] = 'First';
    await finish(success ? saved : refused('about'));
    expect(m.host.querySelector(field)).toHaveProperty('value', 'Second');
    expect(m.find('dialog [role="alert"]')?.textContent).toContain('Second unanswered');
    const visible = m.find('.intro__about')?.textContent;
    group['about'] = 'Second';
    writes.mockResolvedValueOnce(saved);
    await press(m, 'Save');
    await tick();
    expect(m.host.querySelector(field)).toBeNull();
    expect(m.find('.intro__about')?.textContent).toBe('Second');
    const ids = writes.mock.calls.map((call) => call[2]?.operationId);
    expect(ids).toHaveLength(3);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).toBe(ids[2]);
    expect(visible).toBe(success ? 'First' : 'Original');
  },
);

it('allows a direct reaction and still blocks a duplicate on return', async () => {
  const { m, finish, writes, s } = await react();
  await m.click(`.chat-rail a[href$="${DIRECT}"]`);
  await tick();
  await m.click(`[data-message="m2"] ${add}`);
  await m.click('[aria-label="Heart"]');
  await tick();
  expect(s.sent).toMatchObject([{ body: { messageId: 'm2', present: true } }]);
  await m.click(`.chat-rail a[href$="${GROUP}"]`);
  await tick();
  expect(m.host.querySelector(add)).toHaveProperty('disabled', true);
  await m.click(add);
  expect(m.find('[aria-label="Heart"]')).toBeNull();
  await finish(refused('emoji'));
  expect(m.find('[role="alert"]')?.textContent).toContain('FIELD_VALUE_INVALID');
  expect(writes).toHaveBeenCalledTimes(2);
});

it('keeps a subsequent successful choice when the first receipt arrives last', async () => {
  const { m, group, finish, writes, s } = await cancelSave();
  await press(m, 'Edit description');
  await m.type(field, 'Second');
  group['about'] = 'First';
  writes.mockImplementationOnce(() => {
    group['about'] = 'Second';
    return Promise.resolve({ ok: true, value: { recordId: GROUP, revision: 2 } });
  });
  await press(m, 'Save');
  await tick();
  expect(m.find('.intro__about')?.textContent).toBe('Second');
  const reads = s.reads.length;
  await finish(saved);
  expect(m.find('.intro__about')?.textContent).toBe('Second');
  expect(writes).toHaveBeenCalledTimes(2);
  expect(s.reads.slice(reads)).toEqual(['conversations']);
});

it('rereads only the original messages after a late reaction success', async () => {
  const { m, finish, s, writes } = await react();
  await m.click(`.chat-rail a[href$="${DIRECT}"]`);
  await tick();
  await m.type('.chat-main textarea', 'Still here');
  s.reads.length = 0;
  await finish(saved);
  expect(s.reads.filter((read) => read.startsWith('messages'))).toEqual([`messages ${GROUP}`]);
  expect(m.find('.chat-main textarea')).toHaveProperty('value', 'Still here');
  expect(m.host.querySelector(add)).toHaveProperty('disabled', false);
  expect(writes).toHaveBeenCalledTimes(1);
});

it('shares a pending save when the reopened editor submits the same words', async () => {
  const { m, finish, group, writes } = await cancelSave();
  await press(m, 'Edit description');
  await m.type(field, 'First');
  await press(m, 'Save');
  group['about'] = 'First';
  await finish(saved);
  expect(writes).toHaveBeenCalledTimes(1);
  expect(m.host.querySelector(field)).toBeNull();
  expect(m.find('.intro__about')?.textContent).toBe('First');
});
