// SPDX-License-Identifier: AGPL-3.0-only
// Resources shared by the registered-page captures, with runner-owned timeout cleanup.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { createServer } from 'vite';
import { onTestFinished } from 'vitest';
import { launchChromium } from '../support/chromium.ts';
import { fetchAssets, MODE, readAssets, readPacket, type Packet } from './packet.ts';

/** The app served from source by its own Vite config, at a free local port. */
export async function serveApp(): Promise<{ app: URL; close: () => Promise<void> }> {
  // No API behind it on any machine: its proxy points at a closed port, never at
  // an API another run left listening on the default one.
  const api = process.env['API_ORIGIN'];
  process.env['API_ORIGIN'] = 'http://127.0.0.1:9';
  const server = await createServer({
    configFile: new URL('../../apps/web/vite.config.ts', import.meta.url).pathname,
    logLevel: 'silent',
    server: { port: 0, strictPort: false },
  });
  if (api === undefined) delete process.env['API_ORIGIN'];
  else process.env['API_ORIGIN'] = api;
  try {
    await server.listen();
    return { app: new URL(server.resolvedUrls?.local[0] ?? ''), close: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}

/** The made-up session file, rewritten for the origin the app is served at. */
export function madeUpSession(app: URL, dir: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'session.json');
  const state = JSON.parse(
    readFileSync(new URL('made-up-session.json', import.meta.url), 'utf8'),
  ) as { origins: { origin: string }[] };
  for (const one of state.origins) one.origin = app.origin;
  writeFileSync(file, JSON.stringify(state));
  return file;
}

/** The pinned browser and the served app, signed in with the made-up session. */
export type SignedInApp = { browser: Browser; packet: Packet; app: URL; session: string };

/**
 * Starts what every browser leg draws on, in its order: the packet's faces
 * fetched, the pinned browser, the app served from source and the made-up
 * session; hands them to `use` and closes them after. No browser: the launch
 * throws, so a test on what `use` draws fails and never skips.
 */
export async function withSignedInApp<T>(use: (at: SignedInApp) => Promise<T>): Promise<T> {
  const packet = readPacket();
  await fetchAssets(readAssets(), packet);
  const browser = await launchChromium(MODE);
  // A test timeout does not cancel its async callback. Close the resources
  // from the runner's own completion hook as well as the callback's finally.
  try {
    onTestCompletion(() => browser.close());
    const { app, close } = await serveApp();
    onTestCompletion(close);
    try {
      const dir = mkdtempSync(join(tmpdir(), 'made-up-session-'));
      const remove = () => rmSync(dir, { recursive: true, force: true });
      onTestCompletion(remove);
      try {
        return await use({ browser, packet, app, session: madeUpSession(app, dir) });
      } finally {
        remove();
      }
    } finally {
      await close();
    }
  } finally {
    await browser.close();
  }
}

/** Plain Node gallery legs have no current test; their finally blocks own cleanup. */
function onTestCompletion(close: () => void | Promise<void>): void {
  try {
    onTestFinished(close);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.message !== 'Hook onTestFinished() can only be called inside a test'
    )
      throw error;
  }
}
