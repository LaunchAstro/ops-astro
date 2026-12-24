// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CallResult, OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount } from '../surfaces/mount.tsx';
import { NO, until } from '../surfaces/team-chat-command-fixture.tsx';
import { GROUP, server } from '../surfaces/team-chat-stand-in.ts';

const composer = 'input[aria-label="Message Bo"]';
const draft = '@Bo this message has not left';
const reason = 'Lunch';
const away = {
  ok: true,
  value: {
    you: 'p-me',
    people: [
      { personId: 'p-me', name: 'Ana Bell', availability: { state: 'away', reason } },
      { personId: 'p-bo', name: 'Bo Reyes', availability: null },
      { personId: 'p-cy', name: 'Cy Tran', availability: null },
    ],
  },
} as const;

afterEach(() => {
  vi.restoreAllMocks();
});

function team(client: OperationsClient, grantKey: string, address = '/team') {
  return (
    <ChatListProvider client={client} grantKey={grantKey}>
      <TeamScreen client={client} grantKey={grantKey} address={address} storage={null} />
    </ChatListProvider>
  );
}

async function setAway(accepted = true) {
  const api = server();
  const page = await mount(team(api.client, 'alpha:me'));
  await until(() => page.text().includes('words m2'));
  const save = vi
    .spyOn(api.client, 'setAvailability')
    .mockResolvedValue(
      accepted
        ? { ok: true, value: {} }
        : { refused: true, code: 'FIELD_VALUE_INVALID', names: ['reason'], fixes: [] },
    );
  let release!: (value: CallResult<unknown>) => void;
  const directory = new Promise<CallResult<unknown>>((resolve) => {
    release = resolve;
  });
  const next = vi.spyOn(api.client, 'read').mockReturnValueOnce(directory);
  const field = page.host.querySelector(composer);
  await page.type(composer, draft);
  await page.click('.tmc__me .tmc__set');
  await page.type('.tmc__me input[name="reason"]', reason);
  expect(field).toHaveProperty('value', draft);
  await page.click('.tmc__me button[type="submit"]');
  expect(save).toHaveBeenCalledExactlyOnceWith(
    { state: 'away', reason },
    expect.stringMatching(/^[0-9a-f-]{36}\.[1-9][0-9]*$/u),
  );
  if (accepted) expect(next).toHaveBeenCalledExactlyOnceWith('team.list', {});
  else expect(next).not.toHaveBeenCalled();
  expect(api.sent).toHaveLength(0);
  return {
    page,
    field,
    api,
    finish: async (result: CallResult<unknown>) => {
      await act(async () => {
        release(result);
        await directory;
      });
    },
  };
}

it('keeps the direct message when Away is refused without a refresh', async () => {
  const { page } = await setAway(false);
  expect(page.host.querySelector('[role="alert"]')).not.toBeNull();
  expect(page.host.querySelector(composer)).toHaveProperty('value', draft);
});

it('keeps the same direct message editor through a slow Away refresh, including further typing', async () => {
  const { page, field, api, finish } = await setAway();
  expect(page.host.querySelector(composer)).toBe(field);
  expect(field).toHaveProperty('value', draft);
  expect(page.text()).toContain('words m2');
  await page.type(composer, `${draft} yet`);
  await finish(away);
  expect(page.host.querySelector('.tmc__me')?.textContent).toContain('You are away: Lunch');
  expect(page.text()).toContain('words m2');
  expect(page.host.querySelector(composer)).toBe(field);
  expect(field).toHaveProperty('value', `${draft} yet`);
  expect(api.sent).toHaveLength(0);
});

it('withdraws the conversation when the directory refuses the refresh', async () => {
  const { page, finish } = await setAway();
  await finish(NO);
  expect(page.host.querySelector('[data-outcome="denied"]')).not.toBeNull();
  expect(page.host.querySelector('.tmc__conv')).toBeNull();
  expect(page.text()).not.toContain('Bo Reyes');
});

it('ignores the previous reader’s late directory answer', async () => {
  const { page, finish, api } = await setAway();
  await page.render(team(api.client, 'beta:me'));
  await until(() => page.host.querySelector(composer) !== null);
  expect(page.host.querySelector(composer)).toHaveProperty('value', '');
  await page.type(composer, 'New reader');
  await finish(away);
  expect(page.text()).not.toContain(reason);
  expect(page.host.querySelector(composer)).toHaveProperty('value', 'New reader');
});

it('keeps the newly selected group and its own draft when the directory answers', async () => {
  const { page, finish, api } = await setAway();
  await page.render(team(api.client, 'alpha:me', `/team?conversation=${GROUP}`));
  const group = 'input[aria-label="Message Shoot crew"]';
  expect(page.host.querySelector(composer)).toBeNull();
  expect(page.host.querySelector(group)).toHaveProperty('value', '');
  await page.type(group, 'Group only');
  await finish(away);
  expect(page.text()).toContain('words g1');
  expect(page.host.querySelector(group)).toHaveProperty('value', 'Group only');
  expect(page.host.querySelector(composer)).toBeNull();
  expect(api.sent).toHaveLength(0);
});
