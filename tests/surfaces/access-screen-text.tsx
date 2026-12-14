// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's screen text helpers for the surface tests, split from
// `access-screen-world.tsx` (which re-exports them): a page as text, the main
// text with support codes taken out, and a kit select chosen by its label.

import { expect } from 'vitest';
import type { Mounted } from './mount.tsx';

/** The open person or agent page, as text. */
export const pageText = (view: Mounted): string =>
  view.find('[data-access="person"], [data-access="agent"]')?.textContent ?? '';

/**
 * The screen's text with each small support code taken out: what a person
 * reads as the main text. A `collection:action` code left in it is a raw
 * code shown as main text.
 */
export function mainText(view: Mounted, selector = '[data-screen="access"]'): string {
  const root = view.find(`${selector}`);
  const copy = root?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll('[data-code]').forEach((code) => code.remove());
  return copy?.textContent ?? '';
}

/** A `collection:action` code anywhere in a text. */
export const RAW_CODE = /\b[a-z]+:[a-z]+\b/u;

/** Choose an option of a kit select by its label, the way a person does. */
export async function choose(view: Mounted, field: string, label: string): Promise<void> {
  await view.click(`[data-field="${field}"] button.sel__btn`);
  const option = view
    .all(`[data-field="${field}"] [role="option"]`)
    .find((each) => each.textContent === label);
  expect(option, `${field}: ${label}`).toBeDefined();
  await view.click(`#${option?.id ?? ''}`);
}
