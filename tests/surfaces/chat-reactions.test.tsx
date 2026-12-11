// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AddReaction, ReactionCounts } from '../../packages/ui/src/surfaces/ChatReactions.tsx';
import { mount } from './mount.tsx';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
const message = {
  id: 'message',
  body: 'Hello',
  at: '2026-12-11T00:00:00Z',
  author: 'Tess',
  authorId: 'tess',
};

it('the picker exposes exactly six named keyboard controls and restores focus on Escape', async () => {
  const onReact = vi.fn();
  const m = await mount(<AddReaction message={message} onReact={onReact} pending={false} />);
  const trigger = m.find('[aria-label="Add reaction"]') as HTMLButtonElement;
  trigger.focus();
  await m.click('[aria-label="Add reaction"]');
  expect(m.all('[aria-label="Choose a reaction"] button')).toHaveLength(6);
  expect(m.find('[aria-label="Rocket"]')?.tagName).toBe('BUTTON');
  await m.click('[aria-label="Rocket"]');
  expect(onReact).toHaveBeenCalledExactlyOnceWith('message', '🚀', true);
  expect(document.activeElement).toBe(trigger);
  await m.click('[aria-label="Add reaction"]');
  await act(() => {
    m.find('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  expect(m.find('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('count buttons announce counts and own state and submit the desired opposite state', async () => {
  const onReact = vi.fn();
  const m = await mount(
    <ReactionCounts
      message={{
        ...message,
        reactions: [
          { emoji: '👍', count: 2, mine: true },
          { emoji: '👀', count: 1, mine: false },
        ],
      }}
      onReact={onReact}
      pending={false}
    />,
  );
  expect(m.find('[aria-label="Thumbs up: 2"]')?.getAttribute('aria-pressed')).toBe('true');
  await m.click('[aria-label="Thumbs up: 2"]');
  await m.click('[aria-label="Eyes: 1"]');
  expect(onReact.mock.calls).toEqual([
    ['message', '👍', false],
    ['message', '👀', true],
  ]);
  expect(m.text()).not.toContain('Tess');
});

it('pending and departed controls cannot submit a reaction', async () => {
  const onReact = vi.fn();
  const m = await mount(<AddReaction message={message} onReact={onReact} pending />);
  await m.click('button');
  expect(m.find('dialog')).toBeNull();
  expect(onReact).not.toHaveBeenCalled();
  await m.render(
    <ReactionCounts
      message={{ ...message, reactions: [{ emoji: '👍', count: 1, mine: true }] }}
      pending={false}
    />,
  );
  expect(m.find('button')?.hasAttribute('disabled')).toBe(true);
});
