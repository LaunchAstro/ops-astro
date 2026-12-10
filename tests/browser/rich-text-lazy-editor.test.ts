// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { Page } from 'playwright';
import { launchChromium } from '../support/chromium.ts';

async function pasteAndSave(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Edit text', exact: true }).click();
  const box = page.getByRole('textbox', { name: 'Description', exact: true });
  await box.focus();
  await box.press('ControlOrMeta+a');
  await box.evaluate((element) => {
    const data = new DataTransfer();
    data.setData(
      'text/html',
      '<img src="https://example.com/must-not-load.png"><script>bad()</script><p><strong>Pasted</strong></p>',
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
  });
  expect(await box.locator('img,script').count()).toBe(0);
  await box.press('ControlOrMeta+Enter');
  expect(await page.locator('[data-saved-markdown]').textContent()).toContain('**Pasted**');
}

it('a lazy editor mounts in Chromium, accepts Markdown input rules and saves', async () => {
  const server = await createServer({
    configFile: false,
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 0,
      fs: { deny: ['**/.local/**', '**/.git/**', '.env', '.env.*'] },
    },
  });
  await server.listen();
  const browser = await launchChromium();
  try {
    const address = server.httpServer?.address();
    if (address === null || typeof address !== 'object') throw new Error('Missing proof server');
    const page = await browser.newPage();
    const errors: string[] = [];
    const externalRequests: string[] = [];
    page.on('pageerror', (error) => {
      errors.push(error.message);
    });
    await page.route('https://**', (route) => {
      externalRequests.push(route.request().url());
      return route.abort();
    });
    await page.goto(`http://127.0.0.1:${address.port}/tests/rich-text/fixture/index.html`);
    await page.getByRole('button', { name: 'Edit text', exact: true }).click();
    const box = page.getByRole('textbox', { name: 'Description', exact: true });
    await box.waitFor({ timeout: 5000 });
    await box.focus();
    await box.press('ControlOrMeta+a');
    await box.press('Backspace');
    await box.pressSequentially('## Heading');
    expect(await box.locator('h3').textContent()).toBe('Heading');
    await box.press('ControlOrMeta+Enter');
    expect(await page.locator('[data-saved-markdown]').textContent()).toBe('## Heading');
    await pasteAndSave(page);
    expect(externalRequests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await server.close();
  }
}, 30_000);
