// SPDX-License-Identifier: AGPL-3.0-only
//
// The profile steps of the C23 harness leg (mp-2-8-harness.test.tsx): the two
// answers the page reads and writes, the menu's items and what lies under it,
// and the Profile dialog's cancel and save, each on the page the leg opened.

import type { Page } from 'playwright';
import { expect } from 'vitest';

/** Answer the profile read and the profile save for Mia Hart, the save changing what the read returns. */
export async function answerProfile(page: Page): Promise<void> {
  let profile = {
    personId: 'mine',
    actorId: 'a1',
    name: 'Mia Hart',
    presence: 'online',
    photo: null,
    timeZone: null,
    pronunciation: '',
    about: '',
  };
  await page.route('**/account/profiles', (route) =>
    route.fulfill({ json: { personId: 'mine', profiles: [profile] } }),
  );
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
