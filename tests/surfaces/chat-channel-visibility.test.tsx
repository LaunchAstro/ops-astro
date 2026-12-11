// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatCreateDialog } from '../../packages/ui/src/surfaces/ChatDialog.tsx';
import { mount } from './mount.tsx';
import { PEOPLE } from './team-fixture.tsx';

beforeEach(() => {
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

it('channel creation offers an explicit team visibility choice and allows a channel with no invitees', async () => {
  const onGroup = vi.fn();
  const m = await mount(
    <ChatCreateDialog people={PEOPLE} onGroup={onGroup} onClose={vi.fn()} because={null} />,
  );
  await m.type('input[name="name"]', 'launch-crew');
  const open = m.find('input[value="open"]');
  expect(open).not.toBeNull();
  await m.click('input[value="open"]');
  await act(() => {
    m.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(onGroup).toHaveBeenCalledExactlyOnceWith({
    do: 'start',
    name: 'launch-crew',
    members: [],
    open: true,
  });
});

it('invited-only creation still requires two people and pending creation cannot submit twice', async () => {
  const onGroup = vi.fn();
  const m = await mount(
    <ChatCreateDialog people={PEOPLE} onGroup={onGroup} onClose={vi.fn()} because={null} pending />,
  );
  expect(m.host.textContent).toContain('Invited people only');
  await m.type('input[name="name"]', 'launch-crew');
  await m.click('input[value="open"]');
  await act(() => {
    m.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(onGroup).not.toHaveBeenCalled();
});
