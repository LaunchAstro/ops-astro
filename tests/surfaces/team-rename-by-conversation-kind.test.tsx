// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it, vi } from 'vitest';
import { talkOf, type ChatModel } from '../../apps/web/src/screens/team/chat.ts';
import { keepHistory } from '../../apps/web/src/screens/team/chat-history.ts';
import { channelNameOf } from '../../packages/core-records/src/team/channels.ts';
import { groupNameOf } from '../../packages/core-records/src/team/groups.ts';
import { TeamPanel } from '../../packages/ui/src/surfaces/Team.tsx';
import { mount } from './mount.tsx';
import { ME, props } from './team-fixture.tsx';

const conversationId = 'room';
const joinedAt = '2026-12-01T00:00:00Z';
const field = 'form.tmc__renaming input[name="name"]';
const submit = 'form.tmc__renaming button[type="submit"]';

async function rename(kind: 'channel' | 'group', name: string) {
  const run = vi.fn<ChatModel['run']>(() =>
    // The panel reads the answer (#4055); what it says is not this suite's.
    Promise.resolve({ unavailable: true, because: 'Not asked here.' }),
  );
  const view = {
    conversationId,
    joinedAt,
    kind,
    name: 'planning',
    members: [ME, 'p-remy', 'p-len'],
    lastRead: null,
    lastMessageAt: null,
    unread: 0,
    canManage: true,
  };
  const history = { conversationId, joinedAt, departed: false, lastRead: null, messages: [] };
  const talk = talkOf(
    {
      list: [view],
      held: { room: keepHistory(view, { ...history, ok: true }, ME) },
      settled: true,
      retryList: undefined,
      follow: () => vi.fn(),
      reread: vi.fn(),
      run,
    },
    ME,
  );
  if (talk === null) throw new Error('Missing conversation');
  const conversations = { ...talk, unsent: [], onResend: vi.fn(), onDiscard: vi.fn() };
  const panel = await mount(<TeamPanel {...props()} conversations={conversations} />);
  await panel.click('[data-group="room"]');
  await panel.click('.tmc__ghead .tmc__rename');
  await panel.type(field, name);
  await panel.click(submit);
  const draft = panel.host.querySelector<HTMLInputElement>(field)?.value;
  return { draft, commands: run.mock.calls };
}

it('a private group accepts Launch week and trims the name', async () => {
  expect(groupNameOf(' Launch week ')).toBe('Launch week');
  const result = await rename('group', ' Launch week ');
  expect(result.commands).toEqual([['chat.rename_group', { conversationId, name: 'Launch week' }]]);
});

it('a channel accepts a hyphenated name', async () => {
  expect(channelNameOf('Launch-Week')).toBe('launch-week');
  const result = await rename('channel', 'launch-week');
  expect(result.commands).toEqual([['chat.rename_group', { conversationId, name: 'launch-week' }]]);
});

it('a blank rename leaves the name editable and sends nothing', async () => {
  expect(await rename('channel', '   ')).toEqual({ draft: '   ', commands: [] });
});

it('a channel keeps Launch week editable for correction', async () => {
  expect(channelNameOf('Launch week')).toBeUndefined();
  const result = await rename('channel', 'Launch week');
  expect(result.draft, JSON.stringify(result)).toBe('Launch week');
});

it.each([' launch-week ', ' Launch-WEEK9 ', 'K', ` ${'X'.repeat(80)} `])(
  'a channel sends the command name once for "%s"',
  async (value) => {
    const name = channelNameOf(value);
    expect(name).toBeDefined();
    const result = await rename('channel', value);
    expect(result.commands).toEqual([['chat.rename_group', { conversationId, name }]]);
    expect(result.draft).toBeUndefined();
  },
);

it.each(['Launch week', 'a_b', 'a'.repeat(81), '  ', 'ſ'])(
  'a channel keeps "%s" editable without a command',
  async (value) => {
    expect(channelNameOf(value)).toBeUndefined();
    expect(await rename('channel', value)).toEqual({ draft: value, commands: [] });
  },
);

it('a private group counts spaces inside a name and ignores padding at the limit', async () => {
  const value = ` ${'A '.repeat(39)}BC `;
  expect(groupNameOf(value)).toHaveLength(80);
  const result = await rename('group', value);
  expect(result.commands).toEqual([['chat.rename_group', { conversationId, name: value.trim() }]]);
});

it.each(['a'.repeat(81), 'Launch\tweek'])('a private group retains invalid "%s"', async (value) => {
  expect(groupNameOf(value)).toBeUndefined();
  expect(await rename('group', value)).toEqual({ draft: value, commands: [] });
});

it('shows the channel rules in Team, keeps the failed draft and accepts a correction', async () => {
  const team = props({
    groups: [
      {
        id: conversationId,
        kind: 'channel',
        name: 'planning',
        members: [ME],
        canManage: true,
        left: false,
        lastRead: null,
        messages: [],
      },
    ],
  });
  const panel = await mount(<TeamPanel {...team} />);
  await panel.click('[data-group="room"]');
  await panel.click('.tmc__ghead .tmc__rename');
  await panel.type(field, 'Launch week');
  const input = panel.host.querySelector<HTMLInputElement>(field);
  expect(input?.validity.patternMismatch).toBe(true);
  const error = panel.find('form.tmc__renaming .field__error');
  expect(error?.textContent).toMatch(/1 to 80.*letters.*digits.*hyphens/iu);
  expect(input?.getAttribute('aria-describedby')).toBe(error?.id);
  input?.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  expect(team.calls.groups).toEqual([]);
  expect(input?.value).toBe('Launch week');
  await panel.type(field, ' launch-week ');
  expect(input?.checkValidity()).toBe(true);
  await panel.click(submit);
  expect(team.calls.groups).toEqual([{ do: 'rename', id: conversationId, name: 'launch-week' }]);
  expect(panel.host.querySelector(field)).toBeNull();
});
