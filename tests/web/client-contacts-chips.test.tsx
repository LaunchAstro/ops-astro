// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { CONTACTS, LEE, RUTH, card, server, show, unmountAll } from './client-contacts-world.tsx';

afterEach(unmountAll);

const EXTRA = card('extra-contact', 'Mo Diaz');
const LAST = card('last-contact', 'Ada Quinn');

async function foldsAfterThree(): Promise<void> {
  const view = await show(server().send, { contacts: [...CONTACTS, EXTRA, LAST] });
  expect(view.all('[data-contact-chip]')).toHaveLength(3);
  expect(view.find('[data-contact-more]')?.textContent).toBe('Show more');
  await view.click('[data-contact-more]');
  expect(view.all('[data-contact-chip]')).toHaveLength(4);
  expect(view.find('[data-contact-more]')?.textContent).toBe('Show fewer');
  await view.click('[data-contact-chip="last-contact"]');
  expect(view.find('[data-contact="last-contact"]')?.textContent).toContain('Ada Quinn');
  await view.click('[data-contact-more]');
  expect(view.all('[data-contact-chip]')).toHaveLength(3);
  expect(view.all('[data-contact]')).toHaveLength(0);
}

async function noFoldForThree(): Promise<void> {
  const view = await show(server().send, { contacts: [...CONTACTS, EXTRA] });
  expect(view.all('[data-contact-chip]')).toHaveLength(3);
  expect(view.find('[data-contact-more]')).toBeNull();
}

async function switchingDiscardsDraft(): Promise<void> {
  const { send, sent } = server();
  const view = await show(send);
  await view.click(`[data-contact-chip="${RUTH}"]`);
  await view.click('[data-contact-edit]');
  await view.type(`#contact-${RUTH}-name`, 'Discard me');
  await view.click(`[data-contact-chip="${LEE}"]`);
  expect(view.all('[data-contact]')).toHaveLength(1);
  expect(view.find(`#contact-${RUTH}-name`)).toBeNull();
  await view.click(`[data-contact-chip="${RUTH}"]`);
  expect(view.text()).not.toContain('Discard me');
  expect(sent).toEqual([]);
}

async function mainContactHasAccessibleName(): Promise<void> {
  const view = await show(server().send);
  expect(view.find(`[data-contact-chip="${RUTH}"]`)?.getAttribute('aria-label')).toBe(
    'Ruth Park, main contact',
  );
  expect(view.find(`[data-contact-chip="${LEE}"]`)?.getAttribute('aria-label')).toBe('Lee Wong');
}

describe('contact chips on a client card', () => {
  it('names the main contact in the chip accessible name', mainContactHasAccessibleName);
  it('folds after three and closes a card whose chip is folded away', foldsAfterThree);
  it('offers no fold control for three contacts', noFoldForThree);
  it('switching contact closes the previous editor without saving', switchingDiscardsDraft);
});
