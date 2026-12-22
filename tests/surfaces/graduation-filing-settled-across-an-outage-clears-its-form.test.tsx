// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A filing still in flight across an outage of the region's read: the typed
// form is restored, and the filing's success clears it, so Add files nothing
// more.

import { expect, it } from 'vitest';
import { fileAcrossAnOutage, tick } from './graduation-fixture.tsx';

it('a restored draft is typed again after an outage', async () => {
  const { page } = await fileAcrossAnOutage();
  expect(page.host.querySelector<HTMLInputElement>('[data-mandate-label]')?.value).toBe(
    'Approve posts',
  );
  expect(page.host.querySelector<HTMLInputElement>('[data-mandate-ceiling]')?.value).toBe('500');
});

it('a successful filing across an outage cannot create duplicate authority', async () => {
  const { page, filings, release } = await fileAcrossAnOutage();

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
