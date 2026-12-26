// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { StorageLike } from '../../apps/web/src/session/storage-slot.ts';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DIRECT, server } from '../surfaces/team-chat-stand-in.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

export async function tick(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
}

export async function loadScreen(): Promise<void> {
  // The stand-in schedules list and history responses in separate turns.
  await tick();
  await tick();
  await tick();
}

export function readRooms(): ReturnType<typeof server> {
  const api = server();
  for (const { view } of Object.values(api.chats)) {
    view['lastRead'] = view['lastMessageAt'];
    view['unread'] = 0;
  }
  return api;
}

export const composer = 'input[aria-label="Message Bo"]';

export async function openDirect(
  api: ReturnType<typeof server>,
  storage: StorageLike | null = null,
): Promise<Mounted> {
  const page = await mount(
    <TeamScreen
      client={api.client}
      grantKey="alpha:me:0"
      storage={storage}
      address={`/team?conversation=${DIRECT}`}
    />,
  );
  await loadScreen();
  expect(page.text()).toContain('words m2');
  expect(page.find('input[aria-label="Message Bo"]')).toHaveProperty('value', '');
  return page;
}
