// SPDX-License-Identifier: AGPL-3.0-only
//
// The profile steps of the C23 harness leg (mp-2-8-harness.test.tsx): the two
// answers the page reads and writes, the menu's items and what lies under it,
// and the Profile dialog's cancel and save, each on the page the leg opened.

import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import type { Listener } from '../../packages/core-records/src/index.ts';
import { startLiveTopics } from '../../apps/api/live.ts';
import { business, noop, other, person } from '../api/live-board-stop-support.ts';

/** Answer the profile read and the profile save for Mia Hart, the save changing what the read returns. */
export async function answerProfile(
  page: Page,
  presence: (input: { activeForMs?: number }) => string | undefined = () => 'online',
): Promise<void> {
  let profile = {
    personId: 'mine',
    actorId: 'a1',
    name: 'Mia Hart',
    photo: null,
    timeZone: null,
    pronunciation: '',
    about: '',
  };
  await page.route('**/account/profiles', (route) => {
    const input = route.request().postDataJSON() as { activeForMs?: number };
    const mine = { ...profile, presence: presence(input) };
    return route.fulfill({ json: { personId: mine.personId, profiles: [mine] } });
  });
  await page.route('**/account/profile', (route) => {
    const fields = route.request().postDataJSON() as Record<string, string | null>;
    expect(Object.keys(fields).toSorted()).toEqual([
      'about',
      'name',
      'photo',
      'pronunciation',
      'timeZone',
    ]);
    profile = { ...profile, ...fields };
    return route.fulfill({ json: { profile } });
  });
}

/** The open menu names the status and its three items, and nothing in it is covered. */
export async function menuItemsAreReachable(page: Page): Promise<void> {
  await page.getByText('Online', { exact: true }).waitFor({ timeout: 5000 });
  const items = await page.locator('.who__menu [role="menuitem"]').allTextContents();
  expect(items).toEqual(['Profile', 'Your settings', 'Sign out']);
  await page.waitForSelector('.tabbar');
  for (const selector of ['.who__name', '.who__email', '.who__menu a', '.who__sign-out']) {
    // oxlint-disable-next-line no-await-in-loop
    await page.locator(selector).click({ trial: true, timeout: 2000 });
  }
}

/** Escape drops an edit and returns focus to the circle; Save renames the circle. */
export async function editNameThenSave(page: Page): Promise<void> {
  await page.getByRole('menuitem', { name: 'Profile' }).click();
  const dialog = page.getByRole('dialog', { name: 'Profile' });
  await dialog.getByLabel('Display name').fill('Mia Jones');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.who__trigger:focus', { timeout: 3000 });
  expect(await page.locator('.who__trigger').evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  expect(await page.locator('.who__trigger .av').textContent()).toBe('MH');
  await page.click('.who__trigger');
  await page.getByRole('menuitem', { name: 'Profile' }).click();
  await dialog.getByLabel('Display name').fill('Mia Jones');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.waitForSelector('.who__trigger[aria-label="Mia Jones, signed in"]', {
    timeout: 5000,
  });
  expect(await page.locator('.who__trigger .av').textContent()).toBe('MJ');
}

/** Feed a real rectangular PNG to the file chooser. Inspect the thumbnail the editor draws. */
async function choose(page: Page, name: string, colour: string): Promise<string> {
  const png = await page.evaluate((fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 72;
    canvas.height = 35;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas');
    context.fillStyle = fill;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(',')[1] ?? '';
  }, colour);
  const dialog = page.getByRole('dialog', { name: 'Profile' });
  const previous = await dialog
    .locator('img')
    .first()
    .evaluateAll(([el]) => el?.getAttribute('src') ?? null);
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name }).click();
  await (
    await chooser
  ).setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForFunction(
    (old) => {
      const img = document.querySelector<HTMLImageElement>('.who-profile__photo img');
      return img?.complete && img.src !== old;
    },
    previous,
    { timeout: 5000 },
  );
  const image = await dialog.locator('img').evaluate((img: HTMLImageElement) => ({
    width: img.naturalWidth,
    height: img.naturalHeight,
    src: img.src,
  }));
  expect([image.width, image.height]).toEqual([112, 112]);
  expect(image.src).toMatch(/^data:image\/jpeg;base64,/u);
  return image.src;
}

async function openEditor(page: Page): Promise<void> {
  await page.click('.who__trigger');
  await page.locator('.who__menu').getByText('Online', { exact: true }).waitFor();
  await page.getByRole('menuitem', { name: 'Profile' }).click();
}

async function editPhoto(page: Page): Promise<void> {
  await answerProfile(page);
  const dialog = page.getByRole('dialog', { name: 'Profile' });
  const save = dialog.getByRole('button', { name: 'Save' });
  const pronunciation = dialog.getByLabel('Name pronunciation');
  const about = dialog.getByLabel('About me', { exact: false });
  const reload = async () => {
    await save.click();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload();
    await openEditor(page);
  };

  await openEditor(page);
  await pronunciation.fill('MEE-ah');
  await about.fill('Runs the studio.');
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  expect(await dialog.getByRole('alert').textContent()).toContain('Choose a JPG, PNG or WebP');
  expect(await dialog.locator('img').count()).toBe(0);
  const first = await choose(page, 'Choose photo', 'red');
  await page.route(
    '**/account/profile',
    (route) => route.fulfill({ status: 400, json: { error: 'invalid' } }),
    { times: 1 },
  );
  await save.click();
  expect(await dialog.getByRole('alert').textContent()).toContain(
    'Could not save your profile. Please try again.',
  );
  expect(await dialog.locator('img').getAttribute('src')).toBe(first);
  await reload();
  expect(await pronunciation.inputValue()).toBe('MEE-ah');
  expect(await about.inputValue()).toBe('Runs the studio.');
  expect(await dialog.locator('img').getAttribute('src')).toBe(first);

  const next = await choose(page, 'Change photo', 'blue');
  expect(next).not.toBe(first);
  await reload();
  expect(await dialog.locator('img').getAttribute('src')).toBe(next);
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await reload();
  expect(await dialog.locator('img').count()).toBe(0);
  expect(await page.locator('.who__trigger .av').textContent()).toBe('MH');
}

/** A programmatic click requests a refresh but cannot count as trusted activity. */
async function refresh(page: Page): Promise<void> {
  const trigger = page.locator('.who__trigger');
  const toggle = () => trigger.evaluate((el: HTMLElement) => el.click());
  if (await page.locator('.who__menu').isVisible()) await toggle();
  const response = page.waitForResponse((res) => res.url().endsWith('/account/profiles'));
  await toggle();
  await response;
}

async function resumeActivity(active: Page, idle: Page): Promise<void> {
  const topics = await startLiveTopics({
    listen: () => Promise.resolve(),
    close: () => Promise.resolve(),
  } as unknown as Listener);
  const join = (id: string) => topics.subscribeBoard(id, person, noop, () => Promise.resolve());
  const leave = [join(business), join(business), join(other)];
  try {
    const away = Date.now() + 300_001;
    const connect = async (page: Page) => {
      await page.locator('.who__trigger').waitFor();
      await page.clock.setFixedTime(away);
      let report: unknown;
      await answerProfile(page, (input) => {
        report = input;
        const activity = input.activeForMs
          ? { personId: person, activeUntil: Date.now() + input.activeForMs }
          : undefined;
        return topics.connectedPeople?.(business, activity).get(person);
      });
      await refresh(page);
      expect(report).toEqual({});
      await page.locator('.who__menu').getByText('Away', { exact: true }).waitFor();
      return () => report;
    };
    const activeReport = await connect(active);
    const idleReport = await connect(idle);
    await active.keyboard.press('Shift');
    await active.clock.setFixedTime(away + 11_000);
    await refresh(active);
    expect(activeReport()).toEqual({ activeForMs: 289_000 });
    await active.locator('.who__menu').getByText('Online', { exact: true }).waitFor();
    await refresh(idle);
    expect(idleReport()).toEqual({});
    await idle.locator('.who__menu').getByText('Online', { exact: true }).waitFor();
    expect(topics.connectedPeople?.(other).get(person)).toBe('away');
  } finally {
    for (const disconnect of leave) disconnect();
    await topics.close();
  }
}

export function describeProfileEditing(open: () => Promise<Page>): void {
  it('keeps profile edits through a rejected save, reload, photo replacement and removal', async () => {
    const page = await open();
    try {
      await editPhoto(page);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('trusted input ends Away for both tabs in this business only', async () => {
    const active = await open();
    const idle = await open();
    try {
      await resumeActivity(active, idle);
    } finally {
      await Promise.all([active.close(), idle.close()]);
    }
  }, 60_000);
}
