// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatCreateDialog } from '../../packages/ui/src/surfaces/ChatDialog.tsx';
import { ChatBrowse } from '../../packages/ui/src/surfaces/ChatBrowse.tsx';
import { ChatDescription } from '../../packages/ui/src/surfaces/ChatDescription.tsx';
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
  const open = m.find('[aria-label="Visibility"] button');
  expect(open).not.toBeNull();
  await m.click('[aria-label="Visibility"] button');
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
  await m.click('[aria-label="Visibility"] button');
  await act(() => {
    m.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(onGroup).not.toHaveBeenCalled();
});

it('browse searches descriptions and joins or opens the selected channel', async () => {
  const join = vi.fn();
  const open = vi.fn();
  const m = await mount(
    <ChatBrowse
      channels={[
        {
          conversationId: 'one',
          name: 'launch',
          about: 'Plans for Monday',
          memberCount: 2,
          joined: false,
        },
        { conversationId: 'two', name: 'team', about: null, memberCount: 1, joined: true },
      ]}
      pending={null}
      onJoin={join}
      onOpen={open}
      onCreate={vi.fn()}
    />,
  );
  await m.type('input[type="search"]', 'Monday');
  expect(m.host.textContent).not.toContain('#team');
  await m.click('li button');
  expect(join).toHaveBeenCalledWith('one');
  await m.type('input[type="search"]', 'team');
  await m.click('li button');
  expect(open).toHaveBeenCalledWith('two');
  await m.type('input[type="search"]', 'absent');
  expect(m.host.textContent).toContain('No channels found.');
});

it('description editing sends only the description, including clearing it', async () => {
  const save = vi.fn();
  const m = await mount(
    <ChatDescription
      about="Old description"
      pending={false}
      because={null}
      onSave={save}
      onClose={vi.fn()}
    />,
  );
  await m.type('textarea', '');
  await act(() => {
    m.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(save).toHaveBeenCalledExactlyOnceWith('');
});
