// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { ChatRail } from '../../apps/web/src/screens/team/chat-rail.tsx';
import { ChatOutbox } from '../../apps/web/src/screens/team/outbox.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';
import { store } from './draft-support.tsx';

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});

const tick = async () => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
async function ready(m: Mounted, selector: string, deadline = Date.now() + 1000): Promise<void> {
  await tick();
  if (m.host.querySelector(selector) === null && Date.now() < deadline)
    return ready(m, selector, deadline);
  expect(m.host.querySelector(selector)).not.toBeNull();
}
const ME = 'alpha:me:0';
function groupPage(
  { client }: ReturnType<typeof server>,
  storage: ReturnType<typeof store> | null = null,
) {
  const props = { client, storage, grantKey: ME };
  return <ChatScreen {...props} address={`/chat?conversation=${GROUP}`} navigate={() => {}} />;
}

it('the rail asks only for the conversation list and shares it with the page', async () => {
  const s = server();
  const rail = <ChatRail client={s.client} grantKey={ME} here="/chat" navigate={() => {}} />;
  const m = await mount(
    <ChatListProvider client={s.client} grantKey={ME}>
      {rail}
    </ChatListProvider>,
  );
  // The team's names are asked once the list shows a direct conversation to name.
  await ready(m, '.chat-rail');
  expect(s.reads).toEqual(['conversations']);
  expect(m.text()).toContain('Channels');
  expect(m.text()).toContain('Direct messages');
  expect(m.find('.is-unread .newdot')).not.toBeNull();
  expect(m.find('.chat-rail .cbadge')).toBeNull();
  expect(m.find('a[href*="conversation="]')?.getAttribute('href')).toContain('/chat?conversation=');
  await m.render(
    <ChatListProvider client={s.client} grantKey={ME}>
      {rail}
      {groupPage(s)}
    </ChatListProvider>,
  );
  await ready(m, '.chat-page .chead__name');
  expect(s.reads.filter((one) => one === 'conversations')).toHaveLength(1);
  expect(m.find('.chat-page .chead__name')?.textContent).toBe('Shoot crew');
});

it('picked mentions survive an unanswered send, a reload and a retry with the same operation id', async () => {
  const s = server();
  s.state.unanswered = 'before';
  const page = groupPage(s, store());
  const m = await mount(page);
  await tick();
  await ready(m, 'textarea');
  await m.type('textarea', '@Bo');
  await m.click('[role="option"]');
  await m.type('textarea', '@Bo Reyes please review');
  await m.click('button[type="submit"]');
  await tick();
  const first = s.sent.find((one) => one.at === '/chat/send_group');
  expect(first?.body['mentions']).toEqual(['p-bo']);
  const id = first?.body['operationId'];
  expect(typeof id).toBe('string');
  await m.unmount();
  const again = await mount(page);
  await tick();
  await ready(again, '[data-unsent]');
  expect(again.text()).toContain('@Bo Reyes please review');
  s.state.unanswered = null;
  await again.click('[data-unsent-resend]');
  await tick();
  const sends = s.sent.filter((one) => one.at === '/chat/send_group');
  expect(sends).toHaveLength(2);
  expect(sends[1]?.body).toMatchObject({
    operationId: id,
    mentions: ['p-bo'],
    body: '@Bo Reyes please review',
  });
  expect(again.find('[data-unsent]')).toBeNull();
});

it('an unavailable list refresh keeps the composer, while a refused refresh withdraws it', async () => {
  const s = server();
  const m = await mount(
    <ChatListProvider client={s.client} grantKey={ME}>
      {groupPage(s)}
    </ChatListProvider>,
  );
  await ready(m, 'textarea');
  await m.type('textarea', 'Keep these unsent words');
  const read = vi.spyOn(s.client, 'read');
  read.mockResolvedValueOnce({ unavailable: true, because: 'Connection interrupted.' });
  await act(() => {
    s.send('resync', 'board');
  });
  await tick();
  expect(m.find('textarea')).toHaveProperty('value', 'Keep these unsent words');
  let deny: (() => void) | undefined;
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      deny = () => resolve({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] });
    }),
  );
  await act(() => {
    s.send('resync', 'board');
  });
  await tick();
  expect(m.find('textarea')).toHaveProperty('value', 'Keep these unsent words');
  await act(() => {
    deny?.();
  });
  expect(m.find('textarea')).toBeNull();
  read.mockRestore();
});

async function refusedReply(pick?: 'first' | 'second') {
  const s = server();
  const props = { client: s.client, storage: store(), grantKey: ME };
  const address = `/chat?conversation=${GROUP}&thread=g1`;
  const page = <ChatScreen {...props} address={address} navigate={() => {}} />;
  const first = await mount(page);
  const field = '.chat-thread textarea';
  const body = pick === undefined ? '@Bo Reyes please check' : '@Bo Reyes and @Bo Reyes';
  await ready(first, field);
  await first.type(field, pick === 'second' ? '@Bo Reyes and @Bo' : '@Bo');
  await first.click('.chat-thread [role="option"]');
  if (pick !== 'second') await first.type(field, body);
  s.state.refuse = { refused: true, code: 'FIELD_VALUE_INVALID', names: ['body'], fixes: [] };
  await first.click('.chat-thread button[type="submit"]');
  await ready(first, '.chat-thread [data-unsent="refused"]');
  const sends = () => s.sent.filter((one) => one.at.startsWith('/chat/send_'));
  const reply = { conversationId: GROUP, parentId: 'g1', mentions: ['p-bo'] };
  expect(sends()[0]?.body).toMatchObject({ ...reply, body });
  expect(s.posted.size).toBe(0);
  s.state.refuse = null;
  await first.render(<TeamScreen {...props} address={`/team?conversation=${GROUP}`} />);
  await ready(first, '.tmc__conv [data-unsent="refused"]');
  expect(first.find('[data-unsent-edit]')).toBeNull();
  await first.type('.tmc__conv .composer input', 'Separate draft');
  expect(first.find('[data-unsent-chat]')).toBeNull();
  await first.type('.tmc__conv .composer input', '');
  const href = first.find('[data-unsent-chat]')?.getAttribute('href');
  expect(href).toBe(address);
  await first.unmount();
  const stored = () => new ChatOutbox(props.grantKey, props.storage).snapshot();
  const id = sends()[0]?.body['operationId'];
  expect(stored()).toMatchObject([
    { id, body, parentId: 'g1', mentions: ['p-bo'], state: 'refused' },
  ]);
  const m = await mount(<ChatScreen {...props} address={String(href)} navigate={() => {}} />);
  await ready(m, '.chat-thread [data-unsent-edit]');
  expect(m.find('.chat-main [data-unsent]')).toBeNull();
  await m.click('.chat-thread [data-unsent-edit]');
  expect(m.find('.chat-thread textarea')).toHaveProperty('value', body);
  expect(sends()).toHaveLength(1);
  return { m, s, props, sends, field, reply, stored };
}

it.each([
  { picked: 'second', removed: 'second', mentions: [] },
  { picked: 'second', removed: 'first', mentions: ['p-bo'] },
  { picked: 'first', removed: 'second', mentions: ['p-bo'] },
  { picked: 'first', removed: 'first', mentions: [] },
] as const)(
  'picked the $picked identical name, then removed the $removed after reload',
  async ({ picked, removed, mentions }) => {
    const draft = await refusedReply(picked);
    const input = draft.m.find('.chat-thread textarea') as HTMLTextAreaElement;
    const body = '@Bo Reyes';
    // Both deletions leave the same text. Only the caret tells the editor which end changed.
    await act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      set?.call(input, body);
      const caret = removed === 'first' ? 0 : body.length;
      input.setSelectionRange(caret, caret);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await checkReplay(draft, body, mentions);
  },
);

it('correcting a refused reply from Team keeps its thread and selected mention', async () => {
  const { m, s, sends, field, reply } = await refusedReply();
  const corrected = '@Bo Reyes please check today';
  await m.type(field, corrected);
  await m.click('.chat-thread button[type="submit"]');
  await tick();
  expect([...s.posted.values()]).toEqual([corrected]);
  expect(sends().map((one) => one.at)).toEqual(['/chat/send_group', '/chat/send_group']);
  expect(sends()[1]?.body['operationId']).not.toBe(sends()[0]?.body['operationId']);
  expect(m.find('[data-unsent]')).toBeNull();
  expect(sends()[1]?.body).toMatchObject({ ...reply, body: corrected });
});

it('a second refusal keeps the new selection and a lost answer replays only that reply', async () => {
  const draft = await refusedReply();
  const { m, field } = draft;
  await m.type(field, 'Please check @Cy');
  await m.click('.chat-thread [role="option"]');
  const body = 'Please check @Cy Tran with @Bo Reyes';
  await m.type(field, body);
  await checkReplay(draft, body, ['p-cy']);
});

async function checkReplay(
  { m, s, props, sends, stored }: Awaited<ReturnType<typeof refusedReply>>,
  body: string,
  mentions: readonly string[],
) {
  const submit = '.chat-thread button[type="submit"]';
  s.state.refuse = { refused: true, code: 'FIELD_VALUE_INVALID', names: ['body'], fixes: [] };
  await m.click(submit);
  await ready(m, '.chat-thread [data-unsent-edit]');
  const corrected = { conversationId: GROUP, parentId: 'g1', body, mentions };
  expect(sends()[1]).toEqual({
    at: '/chat/send_group',
    body: { ...corrected, operationId: expect.any(String) },
  });
  expect(stored()).toMatchObject([
    { id: sends()[1]?.body['operationId'], body, parentId: 'g1', mentions, state: 'refused' },
  ]);
  expect(m.all('[data-unsent-words]').map((el) => el.textContent)).toEqual([body]);
  expect(s.posted.size).toBe(0);
  s.state.refuse = null;
  s.state.unanswered = 'after';
  await m.click('.chat-thread [data-unsent-edit]');
  await m.click(submit);
  await ready(m, '[data-unsent-resend]');
  expect(new Set(sends().map((one) => one.body['operationId'])).size).toBe(3);
  expect(sends()[2]?.body).toEqual({ ...corrected, operationId: expect.any(String) });
  expect(stored()).toMatchObject([
    { id: sends()[2]?.body['operationId'], body, parentId: 'g1', mentions, state: 'unanswered' },
  ]);
  await m.render(<TeamScreen {...props} address={`/team?conversation=${GROUP}`} />);
  await ready(m, '[data-unsent-resend]');
  expect(m.find('[data-unsent-chat]')).toBeNull();
  s.state.unanswered = null;
  await m.click('[data-unsent-resend]');
  await tick();
  expect(sends()).toHaveLength(4);
  expect(sends()[3]).toEqual(sends()[2]);
  expect([...s.posted.values()]).toEqual([body]);
  expect(m.find('[data-unsent]')).toBeNull();
  expect(stored()).toEqual([]);
}

it('Team links direct corrections by conversation and keeps unreadable roots out of the editor', async () => {
  const s = server();
  const props = { client: s.client, storage: store(), grantKey: ME };
  const outbox = new ChatOutbox(props.grantKey, props.storage);
  const leave = outbox.mount();
  const entries = [
    { body: '@Bo Reyes hello', mentions: ['p-bo'] },
    { body: 'Reply without a mention', parentId: 'm1' },
    { body: 'Missing root', parentId: 'missing' },
  ];
  for (const entry of entries) {
    const id = s.client.newOperationId();
    outbox.sending({ ...entry, kind: 'direct', to: 'p-bo', id, state: 'sending' });
    outbox.answered(id, 'refused');
  }
  leave();
  const m = await mount(<TeamScreen {...props} />);
  await ready(m, '[data-unsent-chat]');
  expect(m.all('[data-unsent-chat]').map((link) => link.getAttribute('href'))).toEqual([
    `/chat?conversation=${DIRECT}`,
    `/chat?conversation=${DIRECT}&thread=m1`,
  ]);
  expect(m.find('[data-unsent-edit]')).toBeNull();
  expect(m.all('[data-unsent-words]').map((el) => el.textContent)).toEqual(
    entries.map((e) => e.body),
  );
  await m.render(<TeamScreen {...props} grantKey="alpha:other:0" />);
  await ready(m, '.tmc__conv .composer input');
  expect(m.find('[data-unsent]')).toBeNull();
  expect(props.storage.getItem('ops-astro.chat-unsent')).toBeNull();
  expect(s.sent.filter((one) => one.at.startsWith('/chat/send_'))).toEqual([]);
});
