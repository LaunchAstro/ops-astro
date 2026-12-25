// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatPage, type ChatPageProps } from '../../packages/ui/src/index.ts';
import { editedMentions, seedMentions } from '../../apps/web/src/screens/task/mention-bindings.ts';
import { mount } from './mount.tsx';
import { PEOPLE, ME, message } from './team-fixture.tsx';

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
const root = {
  ...message('root', 'p-remy', '2026-12-09T09:00:00Z'),
  body: 'A root',
  parentId: null,
};
const reply = {
  ...message('reply', 'p-remy', '2026-12-09T09:01:00Z'),
  body: 'A reply',
  parentId: 'root',
};
function page(over: Partial<ChatPageProps> = {}): ChatPageProps {
  return {
    name: 'crew',
    conversationId: 'group',
    kind: 'group',
    me: ME,
    people: PEOPLE,
    messages: [root, reply],
    lastRead: null,
    tasks: new Map(),
    target: null,
    canSend: true,
    onRead: vi.fn(),
    onOpenTask: vi.fn(),
    onPeople: null,
    copyLink: vi.fn(() => Promise.resolve()),
    waiting: { unsent: [], onResend: vi.fn(), onDiscard: vi.fn() },
    onSend: vi.fn(),
    searchTasks: vi.fn(() => Promise.resolve([])),
    translateMentions: editedMentions,
    seedMentions,
    ...over,
  };
}
it('root count opens one panel and Back and Escape restore the root action focus', async () => {
  const m = await mount(<ChatPage {...page()} />);
  expect(m.find('.chat-main [data-message="reply"]')).toBeNull();
  await m.click('[data-thread-root="root"]');
  expect(m.find('[aria-label="Thread"] [data-message="root"]')).not.toBeNull();
  expect(m.find('[aria-label="Thread"] [data-message="reply"]')).not.toBeNull();
  expect(m.find('[aria-label="Thread"] [aria-label="Reply in thread"]')).toBeNull();
  await m.click('[aria-label="Back to conversation"]');
  expect(m.find('[aria-label="Thread"]')).toBeNull();
  expect(document.activeElement).toBe(m.find('[data-thread-root="root"]'));
  await m.click('[data-thread-root="root"]');
  await act(() => {
    m.find('[aria-label="Thread"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  expect(m.find('[aria-label="Thread"]')).toBeNull();
  expect(document.activeElement).toBe(m.find('[data-thread-root="root"]'));
});
it('sending in the thread supplies its root and keeps root and reply unsent words separate', async () => {
  const onSend = vi.fn();
  const p = page({
    onSend,
    waiting: {
      unsent: [
        { id: 'root-send', to: 'group', body: 'Root draft', state: 'unanswered' },
        {
          id: 'reply-send',
          to: 'group',
          body: 'Reply draft',
          parentId: 'root',
          state: 'unanswered',
        },
      ],
      onResend: vi.fn(),
      onDiscard: vi.fn(),
    },
  });
  const m = await mount(<ChatPage {...p} />);
  await m.click('[data-thread-root="root"]');
  expect(m.find('.chat-main')?.textContent).toContain('Root draft');
  expect(m.find('.chat-main')?.textContent).not.toContain('Reply draft');
  expect(m.find('[aria-label="Thread"]')?.textContent).toContain('Reply draft');
  await m.type('[aria-label="Thread"] textarea', 'New reply');
  await act(() => {
    m.find('[aria-label="Thread"] form')?.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
  expect(onSend).toHaveBeenCalledExactlyOnceWith('New reply', [], 'root');
});
it('a pasted thread link highlights a readable reply and disappearing roots close without leaking replies', async () => {
  const p = { ...page({ target: 'reply' }), threadId: 'root' };
  const m = await mount(<ChatPage {...p} />);
  expect(
    m.find('[aria-label="Thread"] [data-message="reply"]')?.classList.contains('flash-target'),
  ).toBe(true);
  await m.render(<ChatPage {...p} messages={[reply]} />);
  expect(m.find('[aria-label="Thread"]')).toBeNull();
  expect(m.find('[data-message="reply"]')).toBeNull();
});

it('scrolls to a linked reply once, and not again when somebody posts', async () => {
  const scrolled: (string | undefined)[] = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    if (this.closest('[aria-label="Thread"]') !== null) scrolled.push(this.dataset['message']);
  };
  const p = { ...page({ target: 'reply' }), threadId: 'root' };
  const m = await mount(<ChatPage {...p} />);
  expect(scrolled).toEqual(['reply']);
  const later = { ...reply, id: 'later', at: '2026-12-09T09:02:00Z' };
  await m.render(<ChatPage {...p} messages={[root, reply, later]} />);
  expect(scrolled).toEqual(['reply']);
  await m.render(<ChatPage {...p} messages={[root, reply, later]} target="later" />);
  expect(scrolled).toEqual(['reply', 'later']);
});

it('still reaches a linked reply that arrives late', async () => {
  const scrolled: (string | undefined)[] = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    if (this.closest('[aria-label="Thread"]') !== null) scrolled.push(this.dataset['message']);
  };
  const p = { ...page({ target: 'late' }), threadId: 'root' };
  const m = await mount(<ChatPage {...p} />);
  expect(scrolled).toEqual([]);
  const late = { ...reply, id: 'late', at: '2026-12-09T09:02:00Z' };
  await m.render(<ChatPage {...p} messages={[root, reply, late]} />);
  expect(scrolled).toEqual(['late']);
});

it('keeps unsent words to copy or discard after leaving, replies included, and sends none', async () => {
  const onResend = vi.fn();
  const onDiscard = vi.fn();
  const onSend = vi.fn();
  const unsent = [
    { id: 'root-send', to: 'group', body: 'Root words', state: 'unanswered' as const },
    {
      id: 'reply-send',
      to: 'group',
      body: 'Reply words',
      parentId: 'root',
      state: 'refused' as const,
    },
  ];
  const waiting = { unsent, onResend, onDiscard };
  const m = await mount(<ChatPage {...page({ canSend: false, waiting, onSend })} />);
  expect(m.text()).toContain('You left this channel.');
  expect(m.all('[data-unsent-words]').map((one) => one.textContent)).toEqual([
    'Root words',
    'Reply words',
  ]);
  // It may have landed, and nothing here can settle it any more.
  expect(m.find('[data-unsent="unanswered"]')?.textContent).toContain('It may have been sent.');
  expect(m.find('[data-unsent-resend]')).toBeNull();
  expect(m.find('[data-unsent-edit]')).toBeNull();
  expect(m.find('textarea')).toBeNull();
  await m.click('[data-unsent="refused"] [data-unsent-discard]');
  expect(onDiscard).toHaveBeenCalledExactlyOnceWith('reply-send');
  expect(onResend).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
});

it('leaves the Enter that finishes an input method’s word to the input method, in Safari too', async () => {
  const onSend = vi.fn();
  const m = await mount(<ChatPage {...page({ onSend })} />);
  await m.type('textarea', '日本');
  const enter = async (keyCode: number) =>
    await act(() => {
      m.find('textarea')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', keyCode, bubbles: true, cancelable: true }),
      );
    });
  await enter(229);
  expect(onSend).not.toHaveBeenCalled();
  await enter(13);
  expect(onSend).toHaveBeenCalledExactlyOnceWith('日本', []);
});

it('keeps the line breaks of unsent words, which leaving makes the only copy', () => {
  const css = readFileSync(join(process.cwd(), 'packages/ui/src/styles/10-team.css'), 'utf8');
  expect(css).toMatch(/\.tmc__unsent p\s*\{[^}]*white-space: pre-wrap;/u);
});
