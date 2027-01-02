// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// An entry leaves the Notifications list once it is opened or cleared (owner, 2 January 2027):
// "Clear all" names every entry shown, of any kind; opening the list or its cleared items names nothing,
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
  [...host.querySelectorAll('button')].find((one) => one.textContent === 'Clear all');

it('names every entry the reader is shown, and only on the press', async () => {
  const marked: (readonly string[])[] = [];
  const m = await mount(
    <NotificationsPanel
      {...props({ items, onClear: (cleared) => marked.push(cleared.map((one) => one.id)) })}
    />,
  );
  await m.click('details summary');
  await m.click('[role="tab"]:nth-of-type(2)');
  expect(marked).toEqual([]);
  button(m.host)?.click();
  expect(marked).toEqual([['a1', 'a2', 'b1', 'b2', 'c1', 'i1', 'm1', 'r1', 'm4']]);
});

it('is not drawn with nothing left to clear, or where the host cannot clear', async () => {
  const none = await mount(
    <NotificationsPanel
      {...props({
        items: ITEMS.map((one) => ({ ...one, seenAt: '2026-09-30T00:00:00Z' })),
        onClear: () => {},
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

const OPENED = item('c1', {
  group: 'cedar',
  reason: 'decision',
  seenAt: '2026-09-30T00:00:00Z',
});

it('opening a decision, or its small cross, clears that one entry; an opened one is off the list', async () => {
  const cleared: string[] = [];
  const onClear = (gone: readonly { readonly id: string }[]): void => {
    cleared.push(...gone.map((one) => one.id));
  };
  const m = await mount(<NotificationsPanel {...props({ items: ITEMS, onClear })} />);
  await m.click('a.nt__row[href*="T-c1"]');
  await m.click('button[aria-label="Clear: Task b1"]');
  expect(cleared).toEqual(['c1', 'b1']);
  const seen = [...ITEMS.filter((one) => one.id !== 'c1'), OPENED];
  await m.render(<NotificationsPanel {...props({ items: seen, onClear })} />);
  expect(m.find('.nt__band a.nt__row[href*="T-c1"]')).toBeNull();
  expect(m.find('.nt__closed a.nt__row[href*="T-c1"]')).not.toBeNull();
  await m.unmount();
});
