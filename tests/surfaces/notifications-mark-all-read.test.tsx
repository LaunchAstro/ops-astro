// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4055, #4070 in the Notifications list: "Mark all as read" names the open mentions,
// replies (#4056) and assignments drawn and nothing owed, opening the list or its closed items marks nothing,
// and an entry's door carries the message it is about.

import { expect, it } from 'vitest';
import { NotificationsPanel } from '../../packages/ui/src/index.ts';
import { item, ITEMS, props } from './inbox-fixture.tsx';
import { mount } from './mount.tsx';

const mention = item('m1', { group: 'acme', reason: 'mention', factId: 'msg-1' });
const items = [
  ...ITEMS,
  mention,
  item('r1', { group: 'acme', reason: 'reply', factId: 'msg-r1' }),
  item('m2', { group: 'acme', reason: 'mention', workState: 'cleared', counted: false }),
  item('m3', { group: 'acme', reason: 'mention', access: 'withheld', counted: false }),
  item('m4', {
    group: 'internal',
    reason: 'mention',
    factId: 'msg-4',
    task: undefined,
    conversation: { conversationId: 'c-1', kind: 'channel', name: 'crew' },
  }),
];
const button = (host: HTMLElement): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find((one) => one.textContent === 'Mark all as read');

it('names the open mentions, replies and assignments the reader is shown, and only on the press', async () => {
  const marked: (readonly string[])[] = [];
  const m = await mount(
    <NotificationsPanel {...props({ items, onMarkAllRead: (ids) => marked.push(ids) })} />,
  );
  await m.click('details summary');
  await m.click('[role="tab"]:nth-of-type(2)');
  expect(marked).toEqual([]);
  button(m.host)?.click();
  expect(marked).toEqual([['a1', 'b1', 'b2', 'm1', 'r1', 'm4']]);
});

it('is not drawn with no open mention or assignment, or where the host cannot mark', async () => {
  const none = await mount(
    <NotificationsPanel
      {...props({
        items: ITEMS.filter((one) => one.reason !== 'mention' && one.reason !== 'assignment'),
        onMarkAllRead: () => {},
      })}
    />,
  );
  expect(button(none.host)).toBeUndefined();
  const unable = await mount(<NotificationsPanel {...props({ items })} />);
  expect(button(unable.host)).toBeUndefined();
});

it('a mention’s or a reply’s door carries its message, and no other entry’s does', async () => {
  const asked: (readonly [string, string | undefined])[] = [];
  const door = (key: string, messageId?: string): string => {
    asked.push([key, messageId]);
    return `/${key}`;
  };
  await mount(<NotificationsPanel {...props({ items, taskHref: door, conversationHref: door })} />);
  expect(asked).toEqual(
    expect.arrayContaining([
      ['T-m1', 'msg-1'],
      ['T-r1', 'msg-r1'],
      ['c-1', 'msg-4'],
      ['T-a1', undefined],
    ]),
  );
});
