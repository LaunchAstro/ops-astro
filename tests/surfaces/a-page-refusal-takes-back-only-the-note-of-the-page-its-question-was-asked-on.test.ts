// SPDX-License-Identifier: AGPL-3.0-only
//
// #1467, the drawer's page note as pure moves: a task's page is only being added until an answer
// cites its task, and a refusal for its page says it couldn't be read only when it answers a
// question asked on the page the note still names. A late refusal for an older page, or one
// answering no question, leaves the note of the page added since alone. A page that is not a
// task's, as the server parses it, is said at once not to be read.

import { describe, expect, it } from 'vitest';
import {
  addPage,
  initial,
  said,
  started,
  type AssistantState,
} from '../../apps/web/src/assistant/chats.ts';
import { taskPageRef } from '../../packages/core-records/src/index.ts';

const OLD = { address: '/task/T-gone', shows: 'Task' };
const NEW = { address: '/task/T-here', shows: 'Task' };
const REFUSAL = {
  id: 'failed-9',
  role: 'failed' as const,
  body: 'Models are off for this material until a local model is available, so nothing was sent.',
  cites: [],
};
const ANSWER = { id: 'ai-9', role: 'ai' as const, body: 'It is this.', cites: [] };
const question = (id: string) => ({ id, role: 'user' as const, body: 'What is this?', cites: [] });

const note = (state: AssistantState, key = 'chat-1'): string | undefined =>
  state.chats.find((chat) => chat.key === key)?.messages.find((line) => line.id === 'page')?.body;

describe('a page refusal and the page note', () => {
  it('takes back the claim of the page its question was asked on', () => {
    const asked = said(addPage(initial(), 'chat-1', OLD), 'chat-1', question('user-1'));
    expect(note(said(asked, 'chat-1', REFUSAL, 'user-1'))).toMatch(/couldn’t be read/u);
  });

  it('leaves a page added since alone when the refusal is for the older page', () => {
    const asked = said(addPage(initial(), 'chat-1', OLD), 'chat-1', question('user-1'));
    const replaced = addPage(asked, 'chat-1', NEW);
    expect(note(said(replaced, 'chat-1', REFUSAL, 'user-1'))).toMatch(/^Adding \/task\/T-here /u);
  });

  it('leaves the note alone for a refusal that answers no question', () => {
    const asked = said(addPage(initial(), 'chat-1', OLD), 'chat-1', question('user-1'));
    expect(note(said(asked, 'chat-1', REFUSAL))).toMatch(/^Adding \/task\/T-gone /u);
  });

  it('leaves the note alone for a question asked before any page was added', () => {
    const asked = addPage(said(initial(), 'chat-1', question('user-1')), 'chat-1', OLD);
    expect(note(said(asked, 'chat-1', REFUSAL, 'user-1'))).toMatch(/^Adding \/task\/T-gone /u);
  });

  it('claims the page read only once an answer cites its task', () => {
    const asked = said(addPage(initial(), 'chat-1', NEW), 'chat-1', question('user-1'));
    expect(note(asked)).toMatch(/^Adding \/task\/T-here /u);
    const answer = { ...ANSWER, cites: [{ label: 'Here', href: '/task/T-here' }] };
    expect(note(said(asked, 'chat-1', answer, 'user-1'))).toMatch(/^Read this page into/u);
  });

  it('never claims a page added since read by an answer citing the older page', () => {
    const asked = said(addPage(initial(), 'chat-1', OLD), 'chat-1', question('user-1'));
    const replaced = addPage(asked, 'chat-1', NEW);
    const answer = { ...ANSWER, cites: [{ label: 'Gone', href: '/task/T-gone' }] };
    expect(note(said(replaced, 'chat-1', answer, 'user-1'))).toMatch(/^Adding \/task\/T-here /u);
  });

  it('claims a page added by its id read when the answer cites the task by its key', () => {
    const byId = { address: '/task/22222222-2222-4222-8222-222222222222', shows: 'Task' };
    const asked = said(addPage(initial(), 'chat-1', byId), 'chat-1', question('user-1'));
    const answer = { ...ANSWER, cites: [{ label: 'Here', href: '/task/T-here' }] };
    expect(note(said(asked, 'chat-1', answer, 'user-1'))).toMatch(/^Read this page into/u);
  });

  it('never claims a page added again since by an answer for its earlier addition', () => {
    const asked = said(addPage(initial(), 'chat-1', NEW), 'chat-1', question('user-1'));
    const again = addPage(addPage(asked, 'chat-1', OLD), 'chat-1', NEW);
    const answer = { ...ANSWER, cites: [{ label: 'Here', href: '/task/T-here' }] };
    expect(note(said(again, 'chat-1', answer, 'user-1'))).toMatch(/^Adding \/task\/T-here /u);
  });

  it('never claims a page read by an answer to no question, or to one asked before it', () => {
    const before = addPage(said(initial(), 'chat-1', question('user-1')), 'chat-1', NEW);
    const answer = { ...ANSWER, cites: [{ label: 'Here', href: '/task/T-here' }] };
    expect(note(said(before, 'chat-1', answer, 'user-1'))).toMatch(/^Adding /u);
    expect(note(said(before, 'chat-1', answer))).toMatch(/^Adding /u);
  });

  it('keeps a folded twin’s questions, so its refusal is still matched to its page', () => {
    const twin: AssistantState = {
      ...initial(),
      chats: [
        { ...initial().chats[0]!, key: 'chat-1' },
        { ...initial().chats[0]!, key: 'chat-2', conversationId: 'c-1' },
      ],
    };
    const asked = said(addPage(twin, 'chat-2', OLD), 'chat-2', question('user-1'));
    const folded = started(asked, 'chat-1', 'c-1');
    expect(note(said(folded, 'chat-1', REFUSAL, 'user-1'))).toMatch(/couldn’t be read/u);
  });

  it('claims a folded twin’s page read when the answer to its question cites it', () => {
    const twin: AssistantState = {
      ...initial(),
      chats: [
        { ...initial().chats[0]!, key: 'chat-1' },
        { ...initial().chats[0]!, key: 'chat-2', conversationId: 'c-1' },
      ],
    };
    const asked = said(addPage(twin, 'chat-2', NEW), 'chat-2', question('user-1'));
    const folded = started(asked, 'chat-1', 'c-1');
    const answer = { ...ANSWER, cites: [{ label: 'Here', href: '/task/T-here' }] };
    expect(note(said(folded, 'chat-1', answer, 'user-1'))).toMatch(/^Read this page into/u);
  });
});

describe('a page that is not a task’s', () => {
  it('never claims a page that is not a task’s, spelt as the server parses it', () => {
    const spellings = [
      '/task/T-1',
      '/task/%54-1',
      '/task/%E0%A4%A',
      '/task/22222222-2222-4222-8222-222222222222',
      '/board',
      '/task/',
      '/task',
      '/task/T-1/',
      '/task/T-1/history',
      '/task/T-1?tab=x',
      '/task/T-1#x',
      '//task/T-1',
      ' /task/T-1',
      '/TASK/T-1',
      '/tasks/T-1',
      '/task/T-1\n',
      'https://example.test/task/T-1',
    ];
    for (const address of spellings) {
      const claimed = !(
        note(addPage(initial(), 'chat-1', { address, shows: 'Page' })) ?? ''
      ).startsWith('This page can’t be read');
      expect([address, claimed]).toEqual([address, taskPageRef(address) !== undefined]);
    }
  });
});
