// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { open, until } from './task-reread-fixture.tsx';

// Sol OW-085.4 criterion correctness, retitled by what it proves; its body is Sol's.
it('a refused Agent money write retains its authenticator prompt across the reread', async () => {
  const { api, page } = await open();
  await page.click('[data-tabs="perspective"] [role="tab"]:nth-of-type(2)');
  await page.type('[data-section="agent"] [data-stop="amount"]', '2.50');
  await page.click('[data-section="agent"] [data-stop="top-up"]');
  expect(api.topUps()).toBe(1);
  await until(() => api.reads() >= 2 && page.find('[data-outcome="ready"]') !== null);
  expect(page.find('[data-step-up="prompt"]')).not.toBeNull();
});
