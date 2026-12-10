// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
/* oxlint-disable no-await-in-loop -- one browser and one width and theme at a time */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { launchChromium } from '../support/chromium.ts';

const output = resolve(process.argv[2] ?? '.local/client-references-shots');
const edge = process.argv[3] === 'edge';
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
async function capture(
  width: number,
  theme: 'light' | 'dark',
  mode: 'client' | 'preview',
): Promise<void> {
  const page = await browser.newPage({
    viewport: { width, height: 1000 },
    colorScheme: theme,
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/reference-fixture.html*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html data-theme="${theme}" lang="en-AU"><head><meta name="viewport" content="width=device-width,initial-scale=1"><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script></head><body><div id="app"></div><script type="module" src="/tests/visual/client-references-fixture.tsx"></script></body></html>`,
    }),
  );
  await page.goto(
    `${origin}reference-fixture.html?preview=${mode === 'preview' ? '1' : '0'}&edge=${edge ? '1' : '0'}`,
  );
  await page.waitForSelector('[data-reference="example-a"]');
  if (mode === 'client') {
    await page.locator('[data-reference="example-a"] [data-reference-remove] button').click();
    await page.waitForSelector('[aria-label="Confirm removal"]');
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  await page.screenshot({
    path: resolve(output, `${mode}-${String(width)}-${theme}.png`),
    fullPage: true,
  });
  report.push({ width, theme, mode, edge, overflow, errors });
  if (overflow > 0 || errors.length > 0)
    throw new Error(`Fixture failed at ${String(width)} ${theme} ${mode}.`);
  await page.close();
}
try {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1480, 900, 390]) {
      for (const mode of ['client', 'preview'] as const) await capture(width, theme, mode);
    }
  }
} finally {
  writeFileSync(resolve(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
  await server.close();
}
process.stdout.write(`Reference captures passed: ${String(report.length)}.\n`);
