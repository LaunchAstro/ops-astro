// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
/* oxlint-disable no-await-in-loop -- one browser, width and theme at a time */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { launchChromium } from '../support/chromium.ts';

const output = resolve(process.argv[2] ?? '.local/oa-voice-2742/menu');
mkdirSync(output, { recursive: true });
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  logLevel: 'error',
  plugins: [react()],
  resolve: { alias: { '@launchastro/ui': resolve('packages/ui/src/index.ts') } },
  server: { host: '127.0.0.1', port: 0 },
});
await server.listen();
const browser = await launchChromium({ headless: true });
const report: unknown[] = [];
const origin = server.resolvedUrls?.local[0];
if (origin === undefined) throw new Error('No local fixture server.');
async function capture(width: number, theme: 'light' | 'dark'): Promise<void> {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/menu-fixture.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html data-theme="${theme}" lang="en-AU"><head><meta name="viewport" content="width=device-width,initial-scale=1"><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script></head><body><div id="app"></div><script type="module" src="/tests/visual/client-login-menu-fixture.tsx"></script></body></html>`,
    }),
  );
  await page.goto(`${origin}menu-fixture.html`);
  const links = page.locator('nav[aria-label="Your pages"] a');
  await links.last().waitFor();
  if ((await links.count()) !== 4) throw new Error('Expected exactly four client links.');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  for (const link of await links.all()) {
    const bounds = await link.boundingBox();
    if (bounds === null || bounds.x < 0 || bounds.x + bounds.width > width)
      throw new Error('Client link is clipped.');
  }
  await page.screenshot({
    path: resolve(output, `${String(width)}-${theme}.png`),
    fullPage: true,
  });
  for (const link of await links.all()) {
    await link.focus();
    await page.keyboard.press('Enter');
    if ((await link.getAttribute('aria-current')) !== 'page')
      throw new Error('Keyboard navigation did not select the page.');
  }
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.locator('[data-signed-out]').waitFor();
  report.push({ width, theme, overflow, errors });
  if (overflow > 0 || errors.length > 0)
    throw new Error(`Menu failed at ${String(width)} ${theme}.`);
  await page.close();
}
try {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1480, 900, 390]) await capture(width, theme);
  }
} finally {
  writeFileSync(resolve(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
  await server.close();
}
process.stdout.write(`Client menu captures passed: ${String(report.length)}.\n`);
