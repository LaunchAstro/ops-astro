// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  ChatPage,
  ChatCreateDialog,
  ChatPeopleDialog,
  type ChatPageProps,
} from '../../packages/ui/src/index.ts';
import { editedMentions, seedMentions } from '../../apps/web/src/screens/task/mention-bindings.ts';
import { mount, type Mounted } from './mount.tsx';
import { PEOPLE, ME, LAUNCH, message } from './team-fixture.tsx';

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

function page(over: Partial<ChatPageProps> = {}): ChatPageProps {
  return {
    name: 'shoot-crew',
    conversationId: 'g-crew',
    kind: 'group',
    me: ME,
    people: PEOPLE,
    messages: [
      message('m1', 'p-remy', '2026-12-09T09:00:00Z'),
      message('m2', 'p-remy', '2026-12-09T09:05:00Z'),
      message('m3', 'p-remy', '2026-12-10T09:00:00Z'),
    ],
    lastRead: '2026-12-09T09:05:00Z',
    tasks: new Map(),
    target: null,
    canSend: true,
    onRead: vi.fn(),
    onOpenTask: vi.fn(),
    onPeople: vi.fn(),
    copyLink: vi.fn(() => Promise.resolve()),
    waiting: { unsent: [], onResend: vi.fn(), onDiscard: vi.fn() },
    onSend: vi.fn(),
    searchTasks: vi.fn(() => Promise.resolve([{ key: 'T-48', title: 'Prepare proofs' }])),
    translateMentions: editedMentions,
    seedMentions,
    ...over,
  };
}
async function key(m: Mounted, name: string, shiftKey = false, isComposing = false) {
  await act(() => {
    m.find('textarea')?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: name,
        shiftKey,
        isComposing,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

it('groups close messages from one author and puts a day divider and New before the first unread', async () => {
  const m = await mount(<ChatPage {...page()} />);
  expect(
    m.all('.msg--cont').map((one) => (one instanceof HTMLElement ? one.dataset['message'] : null)),
  ).toEqual(['m2']);
  expect(m.all('.msg__head')).toHaveLength(2);
  expect(m.all('.day:not(.day--new)')).toHaveLength(2);
  expect(m.find('.day--new')?.nextElementSibling?.id).toBe('m3');
  expect(m.find('.feed')?.firstElementChild?.classList.contains('intro')).toBe(true);
  expect(m.find('.intro__name')?.textContent).toBe('#shoot-crew');
  expect(m.find('.chead')?.textContent).not.toContain('very beginning');
});

it('Enter sends once, Shift Enter keeps the message, and composition Enter sends nothing', async () => {
  const p = page();
  const m = await mount(<ChatPage {...p} />);
  await m.type('textarea', 'First line\nSecond line');
  await key(m, 'Enter', true);
  await key(m, 'Enter', false, true);
  expect(p.onSend).not.toHaveBeenCalled();
  await key(m, 'Enter');
  expect(p.onSend).toHaveBeenCalledExactlyOnceWith('First line\nSecond line', []);
  expect((m.find('textarea') as HTMLTextAreaElement).value).toBe('');
});

it('only a picked intact mention sends the person id, and removing it clears the recipient', async () => {
  const p = page();
  const m = await mount(<ChatPage {...p} />);
  await m.type('textarea', '@Remy');
  await m.click('[role="option"]');
  await m.click('button[type="submit"]');
  expect(p.onSend).toHaveBeenLastCalledWith('@Remy Hale', [
    { id: 'p-remy', name: 'Remy Hale', start: 0, end: 10 },
  ]);
  await m.type('textarea', '@Cath');
  await m.click('[role="option"]');
  await m.type('textarea', 'No mention remains');
  await m.click('button[type="submit"]');
  expect(p.onSend).toHaveBeenLastCalledWith('No mention remains', []);
  await m.type('textarea', '@Cath Lea typed without choosing');
  await m.click('button[type="submit"]');
  expect(p.onSend).toHaveBeenLastCalledWith('@Cath Lea typed without choosing', []);
});

it('task suggestions insert a plain key and a readable chip opens the existing task panel callback', async () => {
  const p = page({
    messages: [message('task-message', 'p-remy', '2026-12-09T09:00:00Z', 'Check #T-48 and #T-404')],
    tasks: new Map([
      [
        'T-48',
        {
          key: 'T-48',
          title: 'Prepare proofs',
          state: { word: 'Open', tone: 'wait', reference: 'new_behaviour' },
        },
      ],
    ]),
  });
  const m = await mount(<ChatPage {...p} />);
  expect(m.all('.tchip')).toHaveLength(1);
  expect(m.find('.msg__text')?.textContent).toContain('#T-404');
  await m.click('.tchip');
  expect(p.onOpenTask).toHaveBeenCalledWith('T-48');
  await m.type('textarea', '#proof');
  expect(p.searchTasks).toHaveBeenCalledWith('proof');
  await m.click('[role="option"]');
  expect((m.find('textarea') as HTMLTextAreaElement).value).toBe('#T-48 ');
});

it('a message has thread, copy and task actions, and copying announces the result', async () => {
  const p = page({ target: 'm2' });
  const m = await mount(<ChatPage {...p} />);
  const bar = m.find('.msg__bar');
  expect(
    [...(bar?.querySelectorAll('button') ?? [])].map((one) => one.getAttribute('aria-label')),
  ).toEqual(['Reply in thread', 'Copy link', 'Make a task']);
  expect(m.host.querySelector<HTMLElement>('[data-new-task]')?.dataset['newTaskTitle']).toBe(
    'Message m1',
  );
  expect(m.find('#m2')?.classList.contains('flash-target')).toBe(true);
  await m.click('[aria-label="Copy link"]');
  expect(p.copyLink).toHaveBeenCalledWith('m1');
  expect(m.find('[role="status"]')?.textContent).toBe('Link copied.');
});

it('a failed send keeps retry under its original operation id', async () => {
  const resend = vi.fn();
  const p = page({
    waiting: {
      unsent: [
        {
          id: 'op1',
          to: 'g-crew',
          body: '@Remy Hale please check',
          mentions: ['p-remy'],
          state: 'unanswered',
        },
      ],
      onResend: resend,
      onDiscard: vi.fn(),
    },
  });
  const m = await mount(<ChatPage {...p} />);
  await m.click('[data-unsent-resend]');
  expect(resend).toHaveBeenCalledWith('op1');
});

it('creating an invite-only channel requires a name and two teammates and keeps the dialog open for a refusal', async () => {
  const start = vi.fn();
  const close = vi.fn();
  const m = await mount(
    <ChatCreateDialog
      people={PEOPLE.filter((one) => one.personId !== ME)}
      onGroup={start}
      onClose={close}
      because="That name is already in use."
    />,
  );
  expect(m.find('button[type="submit"]')?.hasAttribute('disabled')).toBe(true);
  await m.type('input[name="name"]', 'shoot-crew');
  await m.click('[data-pick="p-remy"] button');
  await m.click('[data-pick="p-cath"] button');
  await act(() => {
    m.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(start).toHaveBeenCalledExactlyOnceWith({
    do: 'start',
    name: 'shoot-crew',
    members: ['p-remy', 'p-cath'],
  });
  expect(close).not.toHaveBeenCalled();
  expect(m.find('[role="alert"]')?.textContent).toBe('That name is already in use.');
});

it('a channel submission in flight cannot be submitted twice and still has Cancel', async () => {
  const start = vi.fn();
  const m = await mount(
    <ChatCreateDialog
      people={PEOPLE.filter((one) => one.personId !== ME)}
      onGroup={start}
      onClose={() => {}}
      because={null}
      pending
    />,
  );
  await m.type('input[name="name"]', 'shoot-crew');
  await m.click('[data-pick="p-remy"] button');
  await m.click('[data-pick="p-cath"] button');
  expect(m.find('button[type="submit"]')?.hasAttribute('disabled')).toBe(true);
  await act(() => {
    m.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(start).not.toHaveBeenCalled();
  expect(m.text()).toContain('Cancel');
  expect(m.text()).not.toContain('Close');
});

it('the mention tool inserts a separator after existing words and opens the picker', async () => {
  const m = await mount(<ChatPage {...page()} />);
  await m.type('textarea', 'Please');
  await m.click('.composer__foot button');
  expect(m.find('textarea')).toHaveProperty('value', 'Please @');
  expect(m.find('[role="listbox"]')?.getAttribute('aria-label')).toBe(
    'People in this conversation',
  );
});

it('Add people reuses membership controls without adding rename or leave actions', async () => {
  const change = vi.fn();
  const m = await mount(
    <ChatPeopleDialog group={LAUNCH} me={ME} people={PEOPLE} onGroup={change} onClose={() => {}} />,
  );
  expect(m.text()).not.toContain('Rename');
  expect(m.text()).not.toContain('Leave');
  await m.click('.tmc__adding button[type="submit"]');
  expect(change).toHaveBeenCalledWith({ do: 'members', id: LAUNCH.id, add: ['p-len'], remove: [] });
});
