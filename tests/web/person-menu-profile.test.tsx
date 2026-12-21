// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The profile half of the C23 person menu: the signed-in person's connection
// status counts down from their last input and then reads Away, and the menu
// shows only their own status, with no control to set it.

import { expect, it, vi } from 'vitest';
import { json, open, settle } from './mp-2-1-support.tsx';
import { TRIGGER, transport } from './c23-person-menu-support.ts';

it('counts down after entry despite refreshes and synthetic events, then shows Away', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const base = transport();
    const reads: unknown[] = [];
    const fetch: typeof globalThis.fetch = (url, init) => {
      if (!String(url).endsWith('/account/profiles')) return base.fetch(url, init);
      const body = JSON.parse(String(init?.body)) as { activeForMs?: number };
      reads.push(body);
      const mine = {
        personId: 'mine',
        actorId: 'a1',
        name: 'Mia',
        pronunciation: '',
        about: '',
        photo: null,
        timeZone: null,
        presence: body.activeForMs ? 'online' : 'away',
      };
      return Promise.resolve(json({ personId: 'mine', profiles: [mine] }));
    };
    const { view } = await open('/projects/', { fetch });
    await settle();
    expect(reads.at(-1)).toEqual({ activeForMs: 300_000 });
    vi.setSystemTime(Date.now() + 299_999);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }));
    await view.click(TRIGGER);
    await settle();
    expect(reads.at(-1)).toEqual({ activeForMs: 1 });
    expect(view.find('.who__status')?.textContent).toBe('Online');
    vi.setSystemTime(Date.now() + 1);
    await view.click(TRIGGER);
    await view.click(TRIGGER);
    await settle();
    expect(reads.at(-1)).toEqual({});
    expect(view.find('.who__status')?.textContent).toBe('Away');
  } finally {
    vi.useRealTimers();
  }
});

it('shows only the current staff member’s connection status and no status control', async () => {
  const profiles = [
    {
      personId: 'other',
      actorId: 'a2',
      name: 'Other',
      presence: 'online',
      photo: null,
      timeZone: null,
      pronunciation: '',
      about: '',
    },
    {
      personId: 'mine',
      actorId: 'a1',
      name: 'Mia James',
      presence: 'offline',
      photo: null,
      timeZone: null,
      pronunciation: '',
      about: '',
    },
  ];
  const base = transport();
  const fetch: typeof globalThis.fetch = (url, init) =>
    String(url).endsWith('/account/profiles')
      ? Promise.resolve(json({ personId: 'mine', profiles }))
      : base.fetch(url, init);
  const { view } = await open('/projects/', { fetch });
  await settle();
  await view.click(TRIGGER);
  expect(view.find('.who__status')?.textContent).toBe('Offline');
  expect(view.find('.who__name')?.textContent).toBe('Mia James');
  expect(view.find('.who__time')?.textContent).toContain('local time');
  expect(view.find('.who__menu')?.textContent).not.toContain('Other');
  expect(view.find('.who__menu')?.textContent).not.toContain('away');
});
