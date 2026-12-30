// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { READ_NAMES } from '../../apps/web/src/operations/read-names.ts';
import type { ReadName } from '../../apps/web/src/operations/read-names.ts';
import {
  pathOf,
  PREFIX,
  type ChatConversationsResult,
  type ChatMessagesResult,
} from '../../packages/core-wire/src/index.ts';
import { HARBOUR, MERIDIAN } from './made-up-access.ts';
import { MADE_UP_READS, madeUpAnswer, MOCKUP_TASK_KEY, TASKS } from './made-up-api.ts';

// Reads without a general fixture answer. Keep them explicit so a new read
// needs a decision even when a page shows its title without any data.
const NOT_DRAWN = new Set([
  // The team's read of a client's review; no screen draws it (#4209).
  'voice_pack.feedback',
  // No made-up Docs page belongs to a voice pack (#4234).
  'voice_pack.page',
  'questionnaire.handoff',
  'preset.plan',
  'inbox.unattended',
  'definition.attribution',
  'trace.read',
  'privacy.draft_breach_notices',
  'live_correction.read',
  'live_correction.list',
  'live_correction.receipts',
  'review.list',
  'client_login.get',
  // A download needs a separate signed read after the list has loaded.
  'reference.sign_read',
]);

const at = (name: ReadName): string => `${PREFIX.person}alpha${pathOf(name)}`;

describe('the made-up reads the width-and-theme harness draws from', () => {
  it('answers a read at the path the app asks it on, with the made-up rows', () => {
    const answer = madeUpAnswer(`${PREFIX.person}alpha${pathOf('task.board')}`);
    expect(answer).toEqual({
      status: 200,
      json: {
        ok: true,
        tasks: TASKS,
        changedAt: '2026-09-25T04:00:00.000Z',
        viewer: 'p-nathan',
        owed: 0,
      },
    });
  });

  it('answers the live stream as down, so nothing streams into a capture', () => {
    expect(madeUpAnswer(`${PREFIX.person}alpha/live`)).toEqual({ status: 503 });
    expect(madeUpAnswer(`${PREFIX.person}alpha/live/task/T-1`)).toEqual({ status: 503 });
  });

  it('leaves an address it does not know to the network', () => {
    expect(madeUpAnswer('/api/sign-in')).toBeUndefined();
    expect(madeUpAnswer(`${PREFIX.person}alpha${pathOf('task.create')}`)).toBeUndefined();
  });

  it('answers every read a screen draws, so a new read is a decision here', () => {
    const drawn = READ_NAMES.filter((name) => !NOT_DRAWN.has(name));
    expect([...MADE_UP_READS].toSorted()).toEqual([...drawn].toSorted());
  });

  it("answers each conversation's messages by its id, unread as the panel derives it", () => {
    const list = (madeUpAnswer(at('chat.conversations')) as { json: ChatConversationsResult }).json;
    expect(list.conversations.map((view) => view.kind).toSorted()).toEqual(['direct', 'group']);
    for (const view of list.conversations) {
      const { conversationId } = view;
      const read = madeUpAnswer(at('chat.messages'), {}, { conversationId });
      const held = (read as { json: ChatMessagesResult }).json;
      expect(held.conversationId).toBe(conversationId);
      expect(held.lastRead).toBe(view.lastRead);
      expect(held.messages.at(-1)?.at).toBe(view.lastMessageAt);
      const unread = held.messages.filter(
        (m) => m.authorId !== 'p-nathan' && m.at > (view.lastRead ?? ''),
      );
      expect(unread).toHaveLength(view.unread);
    }
    expect(madeUpAnswer(at('chat.messages'), {}, { conversationId: 'cv-none' })).toBeUndefined();
  });
});

it('only answers the exact published GETs and signed-in POSTs', () => {
  const policy = '/api/public/b/alpha/legal/privacy-policy';
  const sessions = '/api/b/alpha/account/sessions/list';
  for (const path of [sessions, at('reference.list'), at('questionnaire.get')]) {
    expect(madeUpAnswer(path, {}, { clientId: HARBOUR.clientId }, 'GET'), path).toBeUndefined();
  }
  expect(madeUpAnswer(policy, {}, {}, 'POST')).toBeUndefined();
  for (const path of [
    '/api/public/legal/breach-runbook',
    '/api/public/b/unknown/legal/privacy-policy',
    `${policy}/live/realtime`,
    `${policy}?version=1.0`,
    `${policy}?version=2&digest=unknown`,
  ])
    expect(madeUpAnswer(path, {}, {}, 'GET'), path).toBeUndefined();
  expect(madeUpAnswer('/api/b/alpha/other/sessions/list')).toBeUndefined();
  expect(madeUpAnswer('/api/b/alpha/reference.list')).toBeUndefined();
  expect(madeUpAnswer('/api/b/alpha/account/sessions/end-others')).toBeUndefined();
  expect(madeUpAnswer(at('reference.sign_read'))).toBeUndefined();
});

it('keeps brand voice as the default and leaves unknown forms and clients unanswered', () => {
  const path = at('questionnaire.get');
  expect(madeUpAnswer(path)).toMatchObject({
    json: { questionnaire: { recordId: 'r-harbour-voice' } },
  });
  expect(madeUpAnswer(path, {}, { form: 'brand_voice' })).toEqual(madeUpAnswer(path));
  expect(madeUpAnswer(path, {}, { clientId: MERIDIAN.clientId })).toBeUndefined();
  expect(madeUpAnswer(path, {}, { form: 'unknown' })).toBeUndefined();
  expect(madeUpAnswer(path, {}, { form: 'unknown', clientId: HARBOUR.clientId })).toBeUndefined();
});

it.each([
  [
    'questionnaire.get',
    { form: 'website_onboarding' },
    { questionnaire: { form: 'website_onboarding', clientId: HARBOUR.clientId } },
  ],
  [
    'reference.list',
    {},
    { clientId: HARBOUR.clientId, references: [{ originalName: 'Writing examples.pdf' }] },
  ],
] as const)('only answers %s with the Harbour client ID', (name, body, json) => {
  expect(madeUpAnswer(at(name), {}, { ...body, clientId: HARBOUR.clientId })).toMatchObject({
    status: 200,
    json,
  });
  expect(madeUpAnswer(at(name), {}, { ...body, clientId: MERIDIAN.clientId })).toBeUndefined();
  expect(madeUpAnswer(at(name), {}, body)).toBeUndefined();
});

it.each(['questionnaire.get', 'reference.list'] as const)(
  'honours failure variants for %s',
  (name) => {
    const clientId = HARBOUR.clientId;
    const body =
      name === 'questionnaire.get' ? { clientId, form: 'website_onboarding' } : { clientId };
    expect(madeUpAnswer(at(name), {}, body)).toMatchObject({ status: 200 });
    expect(madeUpAnswer(at(name), { pending: [name] }, body)).toEqual({ pending: true });
    expect(madeUpAnswer(at(name), { unavailable: [name] }, body)).toEqual({ status: 503 });
    expect(madeUpAnswer(at(name), { refused: [name] }, body)).toMatchObject({
      status: 403,
      json: { refused: true, code: 'SCOPE_NOT_GRANTED' },
    });
  },
);

// The read states (UI-STATES): a variant answers the named reads in another
// state, so the harness can photograph a board with no rows, a task that could
// not be read, a refusal and a read still in flight. Every other read keeps its
// default answer.
describe('the made-up reads in another state', () => {
  const board = `${PREFIX.person}alpha${pathOf('task.board')}`;
  const task = `${PREFIX.person}alpha${pathOf('task.read')}`;

  it('answers a read named empty with no rows, and the rest as before', () => {
    expect(madeUpAnswer(board, { empty: ['task.board'] })).toEqual({
      status: 200,
      json: { ok: true, tasks: [], changedAt: null, viewer: 'p-nathan', owed: 0 },
    });
    expect(madeUpAnswer(task, { empty: ['task.board'] })).toEqual(madeUpAnswer(task));
  });

  it('answers a read named unavailable as a server failure with no refusal body', () => {
    expect(madeUpAnswer(task, { unavailable: ['task.read'] })).toEqual({ status: 503 });
  });

  it("answers a read named refused with the server's one refusal shape", () => {
    expect(madeUpAnswer(board, { refused: ['task.board'] })).toEqual({
      status: 403,
      json: { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] },
    });
  });

  it('holds a read named pending, so the screen stays on its loading state', () => {
    expect(madeUpAnswer(board, { pending: ['task.board'] })).toEqual({ pending: true });
  });

  it('answers exactly as the default with an empty variant', () => {
    expect(madeUpAnswer(board, {})).toEqual(madeUpAnswer(board));
  });

  it("reads the mockup task page's task unranked, as its strip draws it, and any other ranked", () => {
    const read = `${PREFIX.person}alpha${pathOf('task.read')}`;
    const rankOf = (recordId: string) => {
      const answer = madeUpAnswer(read, {}, { recordId });
      if (answer === undefined || !('json' in answer)) throw new Error('task.read not answered');
      return (answer.json as { task: { rank: { number: number | null } } }).task.rank.number;
    };
    expect(rankOf(MOCKUP_TASK_KEY)).toBeNull();
    expect(rankOf('T-1')).toBe(1);
  });
});
