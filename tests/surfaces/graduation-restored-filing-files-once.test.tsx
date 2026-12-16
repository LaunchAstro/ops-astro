// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A standing approval filed while the region's read goes down: its typed form
// comes back with the region, and once the filing's own answer lands that form
// is cleared, so a second press of Add cannot file the same authority again.

import { expect, it } from 'vitest';
import { fileAcrossAnOutage, tick } from './graduation-fixture.tsx';

it('a filing in flight across an outage has its form restored', async () => {
  const { page } = await fileAcrossAnOutage();
  expect(page.host.querySelector<HTMLInputElement>('[data-mandate-label]')?.value).toBe(
    'Approve posts',
  );
});

it('a filing that succeeds after its form was restored cannot file duplicate authority', async () => {
  const { page, filings, release } = await fileAcrossAnOutage();
  expect(page.host.querySelector<HTMLInputElement>('[data-mandate-label]')?.value).toBe(
    'Approve posts',
  );

  release();
  await tick();
  expect(page.find('[data-mandate="mandate-1"]')?.textContent).toContain('Approve posts');
  expect(page.host.querySelector<HTMLButtonElement>('[data-mandate-add]')?.disabled).toBe(false);
  await page.click('[data-mandate-add]');
  await tick();
  expect(
    new Set(filings.map((body) => body['operationId'])).size,
    'A successful filing must clear the restored form before Add can create another mandate',
  ).toBe(1);
});
