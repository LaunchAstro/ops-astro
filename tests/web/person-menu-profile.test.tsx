// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The profile half of the C23 person menu: the signed-in person's connection
// status counts down from their last input and then reads Away, and the menu
// shows only their own status, with no control to set it. A profile save's
// answer belongs to the editor that sent it, also once that one is closed (#4139).

import { act, type ReactElement } from 'react';
import { expect, it, vi } from 'vitest';
import { LateSaveProvider, useLateSave } from '../../packages/ui/src/index.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json, open, settle } from './mp-2-1-support.tsx';
import { TRIGGER, transport, trigger } from './c23-person-menu-support.ts';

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

const DIALOG = '.who dialog';
const NAME = `${DIALOG} input[type="text"]`;
const ABOUT = `${DIALOG} textarea`;
const SAVE = `${DIALOG} button[type="submit"]`;
const LATE = 'Could not save your earlier profile changes. Please try again.';

/** What the page says as an alert, wherever it is drawn. */
const alerts = (): readonly (string | null)[] =>
  [...document.querySelectorAll('[role="alert"]')].map((each) => each.textContent);

async function openProfile(view: Mounted): Promise<void> {
  await view.click(TRIGGER);
  await view.click('.who__menu [aria-haspopup="dialog"]');
}

/** Close the editor, and let the focus it hands back on the next frame land. */
async function dismiss(view: Mounted, way: string): Promise<void> {
  if (way === 'Cancel') await view.click(`${DIALOG} .form__actions .btn--ghost`);
  await act(async () => {
    // Escape reaches a modal dialog as its own cancel event.
    if (way === 'Escape') view.host.querySelector(DIALOG)?.dispatchEvent(new Event('cancel'));
    await new Promise((done) => {
      requestAnimationFrame(done);
    });
  });
  expect(view.host.querySelector(DIALOG)).toBeNull();
}

/** The app with a save of 'Mia Jones' on its way; `answer` lets the oldest open save land. */
async function savingProfile(address = '/projects/') {
  // jsdom draws a dialog but has no modal methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  let mine = {
    personId: 'mine',
    actorId: 'a1',
    name: 'Mia',
    pronunciation: '',
    about: '',
    photo: null,
    timeZone: null,
  };
  const base = transport();
  const saves: ((saved: boolean) => void)[] = [];
  const sent: { name: string; about: string }[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    if (String(url).endsWith('/account/profiles'))
      return Promise.resolve(json({ personId: 'mine', profiles: [mine] }));
    if (!String(url).endsWith('/account/profile')) return base.fetch(url, init);
    const { name, about } = JSON.parse(String(init?.body)) as (typeof sent)[number];
    sent.push({ name, about });
    return new Promise((resolve) => {
      saves.push((saved) => {
        if (saved) mine = { ...mine, name, about };
        resolve(saved ? json({ profile: mine }) : json({ error: 'invalid' }, 400));
      });
    });
  };
  const { view } = await open(address, { fetch });
  await settle();
  await openProfile(view);
  await view.type(NAME, 'Mia Jones');
  await view.click(SAVE);
  const answer = async (saved: boolean): Promise<void> => {
    const land = saves.shift();
    if (land === undefined) throw new Error('No save is on its way');
    land(saved);
    await settle();
  };
  return { view, answer, sent };
}

/** Open the editor again, type a newer name and stand in About me. */
async function newerDraft(view: Mounted): Promise<Element | null> {
  await openProfile(view);
  await view.type(NAME, 'Mia West');
  const about = view.host.querySelector<HTMLTextAreaElement>(ABOUT);
  about?.focus();
  expect(document.activeElement).toBe(about);
  return about;
}

/** What is told of a late failure; each draw leaves its own way to report one in `reports`. */
function Told(props: { readonly reports: (() => void)[] }): ReactElement {
  const { failed, report } = useLateSave();
  props.reports.push(report);
  return <p>{failed ? LATE : ''}</p>;
}

const toldTo = (owner: string, reports: (() => void)[]): ReactElement => (
  <LateSaveProvider owner={owner}>
    <Told reports={reports} />
  </LateSaveProvider>
);

it.each(['Cancel', 'Escape'])('tells of a save that fails after %s', async (way) => {
  const { view, answer } = await savingProfile();
  await dismiss(view, way);
  expect(alerts()).toEqual([]);
  await answer(false);
  expect(alerts()).toEqual([LATE]);
  expect(view.host.querySelector(DIALOG)).toBeNull();
  await act(() => {
    document.querySelector<HTMLElement>('.chat-toast [aria-label="Dismiss"]')?.click();
  });
  expect(alerts()).toEqual([]);
});

it('tells of a save that fails after the change to the client preview, there and back', async () => {
  const { view, answer } = await savingProfile('/clients/acme-dental/');
  await dismiss(view, 'Cancel');
  await view.click('.facesw [data-face="client"]');
  expect(view.host.querySelector('.appbar[data-face="client"]')).not.toBeNull();
  expect(alerts()).not.toContain(LATE);
  await answer(false);
  expect(alerts()).toContain(LATE);
  await view.click('.facesw [data-face="agency"]');
  expect(alerts()).toContain(LATE);
});

it('tells a late failure to its own login and business only', async () => {
  const reports: (() => void)[] = [];
  const view = await mount(toldTo('alpha', reports));
  const ofAlpha = reports.at(-1);
  await act(() => {
    ofAlpha?.();
  });
  expect(view.text()).toBe(LATE);
  await view.render(toldTo('bravo', reports));
  expect(view.text()).toBe('');
  await act(() => {
    ofAlpha?.();
  });
  expect(view.text()).toBe('');
  await view.render(toldTo('alpha', reports));
  expect(view.text()).toBe('');
});

it('tells of the earlier failure inside a reopened editor, its draft and focus kept', async () => {
  const { view, answer } = await savingProfile();
  await dismiss(view, 'Cancel');
  const about = await newerDraft(view);
  await answer(false);
  expect(view.host.querySelector(`${DIALOG} [role="alert"]`)?.textContent).toBe(LATE);
  expect(alerts()).toEqual([LATE]);
  expect(view.host.querySelector(NAME)).toHaveProperty('value', 'Mia West');
  expect(document.activeElement).toBe(about);
});

it('an earlier save that lands leaves a reopened editor open, its draft and focus kept', async () => {
  const { view, answer } = await savingProfile();
  await dismiss(view, 'Cancel');
  const about = await newerDraft(view);
  await answer(true);
  expect(view.host.querySelector(NAME)).toHaveProperty('value', 'Mia West');
  expect(document.activeElement).toBe(about);
  expect(alerts()).toEqual([]);
  // The directory is read again although the editor that saved is gone.
  expect(trigger(view)?.getAttribute('aria-label')).toBe('Mia Jones, signed in');
});

it('a reopened editor saves the name that landed meanwhile with its own one change', async () => {
  const { view, answer, sent } = await savingProfile();
  await dismiss(view, 'Cancel');
  await openProfile(view);
  await view.type(ABOUT, 'Works on Tuesdays');
  await answer(true);
  await view.click(SAVE);
  expect(sent.at(-1)).toEqual({ name: 'Mia Jones', about: 'Works on Tuesdays' });
  expect(view.host.querySelector(NAME)).toHaveProperty('value', 'Mia Jones');
  await answer(true);
  expect(view.host.querySelector(DIALOG)).toBeNull();
  expect(trigger(view)?.getAttribute('aria-label')).toBe('Mia Jones, signed in');
});

it('a save refused in the open editor keeps the draft, says so once and can be sent again', async () => {
  const { view, answer } = await savingProfile();
  await answer(false);
  expect(alerts()).toEqual(['Could not save your profile. Please try again.']);
  expect(view.host.querySelector(NAME)).toHaveProperty('value', 'Mia Jones');
  await view.click(SAVE);
  await answer(true);
  expect(view.host.querySelector(DIALOG)).toBeNull();
  expect(alerts()).toEqual([]);
  expect(trigger(view)?.getAttribute('aria-label')).toBe('Mia Jones, signed in');
});
