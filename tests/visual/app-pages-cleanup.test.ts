// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { withSignedInApp } from './app-pages.ts';

const state = vi.hoisted(() => ({
  browserClose: vi.fn(async () => {}),
  serverClose: vi.fn(async () => {}),
  listen: vi.fn(async () => {}),
  finished: [] as (() => Promise<void>)[],
}));
vi.mock('vitest', async (original) => ({
  ...(await original<typeof import('vitest')>()),
  onTestFinished: (close: () => Promise<void>) => state.finished.push(close),
}));
vi.mock('../support/chromium.ts', () => ({
  launchChromium: async () => ({ close: state.browserClose }),
}));
vi.mock('vite', () => ({
  createServer: async () => ({
    listen: state.listen,
    close: state.serverClose,
    resolvedUrls: { local: ['http://127.0.0.1:5391'] },
  }),
}));
vi.mock('./packet.ts', () => ({
  readPacket: () => ({}),
  readAssets: () => ({}),
  fetchAssets: async () => {},
  MODE: {},
}));
afterEach(async () => {
  await Promise.allSettled(state.finished.map(async (close) => await close()));
  state.finished = [];
  vi.resetAllMocks();
});

it('a failed app startup closes the browser and the server it already created', async () => {
  state.listen.mockRejectedValueOnce(new Error('listen failed'));
  await expect(withSignedInApp(async () => {})).rejects.toThrow('listen failed');
  expect(state.browserClose).toHaveBeenCalled();
  expect(state.serverClose).toHaveBeenCalled();
});

it('a capture failure removes its session and closes its browser and app', async () => {
  let session = '';
  await expect(
    withSignedInApp(async (at) => {
      session = at.session;
      expect(existsSync(session)).toBe(true);
      throw new Error('capture failed');
    }),
  ).rejects.toThrow('capture failed');
  expect(existsSync(session)).toBe(false);
  expect(state.browserClose).toHaveBeenCalled();
  expect(state.serverClose).toHaveBeenCalled();
});

it('a failing browser close still closes the app', async () => {
  state.browserClose.mockRejectedValueOnce(new Error('browser close failed'));
  await expect(withSignedInApp(async () => {})).rejects.toThrow('browser close failed');
  expect(state.serverClose).toHaveBeenCalled();
});

it('test completion closes resources while the capture callback is still pending', async () => {
  let session = '';
  let release: (() => void) | undefined;
  let entered: (() => void) | undefined;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const capture = withSignedInApp(async (at) => {
    session = at.session;
    entered?.();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  try {
    await ready;
    expect(state.finished.length).toBeGreaterThan(0);
    await Promise.all(state.finished.map(async (close) => await close()));
    expect(existsSync(session)).toBe(false);
    expect(state.browserClose).toHaveBeenCalled();
    expect(state.serverClose).toHaveBeenCalled();
  } finally {
    release?.();
    await capture;
  }
});
