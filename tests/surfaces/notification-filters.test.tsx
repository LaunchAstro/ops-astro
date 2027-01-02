// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4059: the filters above the Notifications list, in the panel and on the page.
// Each shows its one kind with the count of its open entries, says so when it has
// none, and holds while the list changes under it.

import { expect, it } from 'vitest';
import {
  InboxPage,
  NotificationsPanel,
  type InboxItem,
  type NotificationsProps,
  type UnreadTaskRow,
} from '../../packages/ui/src/index.ts';
import { item, props, press, rowKeys } from './inbox-fixture.tsx';
import { mount, type Mounted } from './mount.tsx';

const items: readonly InboxItem[] = [
  item('m1', { group: 'acme', reason: 'mention' }),
  item('m2', { group: 'birch', reason: 'mention' }),
  item('m3', { group: 'acme', reason: 'mention', workState: 'cleared', counted: false }),
  item('m4', { group: 'acme', reason: 'mention', access: 'withheld', counted: false }),
  item('r1', { group: 'acme', reason: 'reply' }),
  item('a1', { group: 'cedar', reason: 'assignment' }),
  item('d1', { group: 'cedar', reason: 'decision' }),
];
const unreadTasks: readonly UnreadTaskRow[] = [
  { key: 'T-9', title: 'Launch week', unread: 3, mentions: 1, firstMessageId: 'msg-9' },
  { key: 'T-8', title: null, unread: 1, mentions: 0, firstMessageId: 'msg-8' },
];
const all = (over: Partial<NotificationsProps> = {}) =>
  props({
    items,
    unreadTasks,
    taskHref: (key, messageId) => `/task/${key}${messageId === undefined ? '' : `#${messageId}`}`,
    ...over,
  });

const filters = (m: Mounted): readonly HTMLButtonElement[] => [
  ...m.host.querySelectorAll<HTMLButtonElement>('[aria-label="Show notifications"] button'),
];
const choose = async (m: Mounted, label: string): Promise<void> => {
  const at = filters(m).findIndex((button) => button.textContent?.startsWith(label));
  expect(at, label).toBeGreaterThanOrEqual(0);
  await press(m, `[aria-label="Show notifications"] button:nth-of-type(${String(at + 1)})`);
};
const chosen = (m: Mounted): string | null | undefined =>
  filters(m).find((button) => button.getAttribute('aria-pressed') === 'true')?.textContent;

it.each([
  ['the panel', NotificationsPanel],
  ['the page', InboxPage],
] as const)(
  'in %s each filter shows its kind alone, counted by its open entries',
  async (_where, List) => {
    const m = await mount(<List {...all()} />);
    expect(filters(m).map((button) => button.textContent)).toEqual([
      'All5',
      'Mentions2',
      'Replies1',
      'Assigned1',
      'Unread in tasks2',
    ]);
    expect(chosen(m)).toBe('All5');
    expect(m.all('[role="tab"]')).toHaveLength(2);

    await choose(m, 'Mentions');
    expect(m.all('[role="tab"]')).toHaveLength(0);
    expect(rowKeys(m.host).toSorted()).toEqual(['/task/T-m1', '/task/T-m2', '/task/T-m3']);
    expect(rowKeys(m.find('.nt__closed'))).toEqual(['/task/T-m3']);
    await choose(m, 'Replies');
    expect(rowKeys(m.host)).toEqual(['/task/T-r1']);
    await choose(m, 'Assigned');
    expect(rowKeys(m.host)).toEqual(['/task/T-a1']);
    await choose(m, 'All');
    expect(m.all('[role="tab"]')).toHaveLength(2);
    await m.unmount();
  },
);

it('Unread in tasks shows each task once, with how much is new, and opens the first of it', async () => {
  const p = all();
  const m = await mount(<NotificationsPanel {...p} />);
  await choose(m, 'Unread in tasks');
  expect(rowKeys(m.host)).toEqual(['/task/T-9#msg-9', '/task/T-8#msg-8']);
  expect(m.all('.nt__text').map((one) => one.textContent)).toEqual(['Launch week', 'T-8']);
  expect(m.all('.nt__on').map((one) => one.textContent)).toEqual([
    '3 new messages, 1 mention',
    '1 new message',
  ]);
  // The owed figure is the count's own, whatever waits in tasks.
  expect(m.find('.nt__sum b')?.textContent).toBe('4');
  await press(m, 'a.nt__row');
  expect(p.opened).toEqual([{ kind: 'task', key: 'T-9', beside: false }]);
  await m.unmount();
});

it('an empty filter says so in one line, and a list not read is not called empty', async () => {
  const m = await mount(
    <NotificationsPanel {...all({ items: [item('d1', { group: 'acme' })], unreadTasks: [] })} />,
  );
  const said = async (label: string): Promise<string | undefined> => {
    await choose(m, label);
    expect(rowKeys(m.host)).toEqual([]);
    return m.find('.nt')?.textContent ?? undefined;
  };
  expect(await said('Mentions')).toContain('Nobody has mentioned you.');
  expect(await said('Replies')).toContain('No replies in your threads.');
  expect(await said('Unread in tasks')).toContain('No unread messages in your tasks.');
  await m.render(<NotificationsPanel {...all({ unreadTasks: null })} />);
  expect(m.find('.nt')?.textContent).not.toContain('No unread messages');
  await m.unmount();
});

it('Clear all takes off what the filter shows, and is not there over tasks', async () => {
  const marked: (readonly string[])[] = [];
  const m = await mount(
    <NotificationsPanel {...all({ onClear: (gone) => marked.push(gone.map((one) => one.id)) })} />,
  );
  const button = (): HTMLButtonElement | undefined =>
    [...m.host.querySelectorAll('button')].find((one) => one.textContent === 'Clear all');
  await choose(m, 'Mentions');
  button()?.click();
  await choose(m, 'Replies');
  button()?.click();
  expect(marked).toEqual([['m1', 'm2'], ['r1']]);
  await choose(m, 'Unread in tasks');
  expect(button()).toBeUndefined();
  await m.unmount();
});

it('the choice holds while live changes arrive, and an address chooses once', async () => {
  const m = await mount(<InboxPage {...all({ show: 'tasks' })} />);
  expect(chosen(m)).toBe('Unread in tasks2');
  await choose(m, 'Mentions');
  await m.render(
    <InboxPage
      {...all({
        show: 'tasks',
        items: [...items, item('m9', { group: 'acme', reason: 'mention' })],
        unreadTasks: [],
      })}
    />,
  );
  expect(chosen(m)).toBe('Mentions3');
  expect(rowKeys(m.host)).toContain('/task/T-m9');
  await m.unmount();
});

it('unread messages alone still draw the list, and a host without them draws no filters', async () => {
  const some = await mount(<NotificationsPanel {...all({ items: [], owedCount: 0 })} />);
  expect(filters(some)).toHaveLength(5);
  await some.unmount();
  const none = await mount(<NotificationsPanel {...props()} />);
  expect(filters(none)).toHaveLength(0);
  await none.unmount();
});
