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

async function withEditorPage(run: (page: Page, url: string) => Promise<void>): Promise<void> {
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
    await run(page, `http://127.0.0.1:${address.port}/tests/rich-text/fixture/index.html`);
    expect(externalRequests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await server.close();
  }
}

it(
  'a lazy editor mounts in Chromium, preserves typed heading hashes and saves safe paste',
  () =>
    withEditorPage(async (page, url) => {
      await page.goto(url);
      await page.getByRole('button', { name: 'Edit text', exact: true }).click();
      const box = page.getByRole('textbox', { name: 'Description', exact: true });
      await box.waitFor({ timeout: 5000 });
      await box.focus();
      await box.press('ControlOrMeta+a');
      await box.press('Backspace');
      await box.pressSequentially('## Heading #');
      expect(await box.locator('h3').textContent()).toBe('Heading #');
      await box.press('ControlOrMeta+Enter');
      expect(await page.locator('[data-saved-markdown]').textContent()).toBe('## Heading \\#');
      await pasteAndSave(page);
    }),
  30_000,
);

it(
  'a pending save accepts no further typing, formatting or paste before its host closes',
  () =>
    withEditorPage(async (page, url) => {
      await page.goto(`${url}?hold-save=1`);
      await page.getByRole('button', { name: 'Edit text', exact: true }).click();
      const box = page.getByRole('textbox', { name: 'Description', exact: true });
      await box.waitFor();
      await box.focus();
      await box.press('ControlOrMeta+a');
      await box.press('Backspace');
      await box.pressSequentially('Submitted');
      await box.press('ControlOrMeta+Enter');
      expect(await box.getAttribute('contenteditable')).toBe('false');
      expect(await box.getAttribute('aria-readonly')).toBe('true');
      expect(
        await page.getByRole('toolbar', { includeHidden: true }).getAttribute('inert'),
      ).not.toBeNull();
      await page.keyboard.type('Extra typing');
      await page.keyboard.press('ControlOrMeta+b');
      await box.evaluate((element) => {
        const data = new DataTransfer();
        data.setData('text/plain', 'Extra paste');
        element.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
        );
      });
      expect(await box.textContent()).toBe('Submitted');
      expect(await box.locator('strong').count()).toBe(0);
      await page.evaluate(() => {
        window.dispatchEvent(new Event('rich-text-save-release'));
      });
      await expect
        .poll(() => page.locator('[data-saved-markdown]').textContent())
        .toBe('Submitted');
      await expect.poll(() => page.getByRole('textbox').count()).toBe(0);
    }),
  30_000,
);
