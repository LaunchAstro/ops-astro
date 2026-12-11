// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { Browser } from 'playwright';
import { eachBuiltPage, withSignedInApp } from './app-pages.ts';
import type { Packet } from './packet.ts';

const state = vi.hoisted(() => ({
  browserClose: vi.fn(() => Promise.resolve()),
  serverClose: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve()),
  pageClose: vi.fn(() => Promise.resolve()),
  contextClose: vi.fn(() => Promise.resolve()),
  finished: [] as (() => Promise<void>)[],
  finishError: undefined as Error | undefined,
}));
vi.mock('vitest', async (original) => ({
  ...(await original<typeof import('vitest')>()),
  onTestFinished: (close: () => Promise<void>) => {
    if (state.finishError !== undefined) throw state.finishError;
    state.finished.push(close);
  },
}));
vi.mock('../support/chromium.ts', () => ({
  launchChromium: () => Promise.resolve({ close: state.browserClose }),
}));
vi.mock('vite', () => ({
  createServer: () =>
    Promise.resolve({
      listen: state.listen,
      close: state.serverClose,
      resolvedUrls: { local: ['http://127.0.0.1:5391'] },
    }),
}));
vi.mock('./capture.ts', () => ({
  openSide: () =>
    Promise.resolve({ context: { close: state.contextClose, route: () => Promise.resolve() } }),
  load: () => Promise.resolve({ close: state.pageClose }),
}));
vi.mock('./packet.ts', () => ({
  readPacket: () => ({}),
  readAssets: () => ({}),
  fetchAssets: () => Promise.resolve(),
  MODE: {},
}));
afterEach(async () => {
  await Promise.allSettled(state.finished.map(async (close) => await close()));
  state.finished = [];
  state.finishError = undefined;
  vi.resetAllMocks();
});

it('a failed app startup closes the browser and the server it already created', async () => {
  state.listen.mockRejectedValueOnce(new Error('listen failed'));
  await expect(withSignedInApp(() => Promise.resolve())).rejects.toThrow('listen failed');
  expect(state.browserClose).toHaveBeenCalled();
  expect(state.serverClose).toHaveBeenCalled();
});

it('a capture failure removes its session and closes its browser and app', async () => {
  let session = '';
  await expect(
    withSignedInApp((at) => {
      session = at.session;
      expect(existsSync(session)).toBe(true);
      return Promise.reject(new Error('capture failed'));
    }),
  ).rejects.toThrow('capture failed');
  expect(existsSync(session)).toBe(false);
  expect(state.browserClose).toHaveBeenCalled();
  expect(state.serverClose).toHaveBeenCalled();
});

it('a failing browser close still closes the app', async () => {
  state.browserClose.mockRejectedValueOnce(new Error('browser close failed'));
  await expect(withSignedInApp(() => Promise.resolve())).rejects.toThrow('browser close failed');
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

it('a failed visit names its page, width and theme and closes the page and both contexts', async () => {
  const failure = new Error('screenshot failed');
  const capture = eachBuiltPage(
    {
      browser: {} as Browser,
      packet: {} as Packet,
      app: new URL('http://127.0.0.1:5391'),
      session: 'unused',
      widths: [390],
      themes: ['dark'],
      pages: ['agency:projects-board'],
    },
    () => Promise.reject(failure),
  );
  await expect(capture).rejects.toMatchObject({
    message: expect.stringContaining('agency:projects-board@390-dark'),
    cause: failure,
  });
  expect(state.pageClose).toHaveBeenCalledOnce();
  expect(state.contextClose).toHaveBeenCalledTimes(2);
});

it('a plain Node browser leg still runs its callback and closes every resource', async () => {
  state.finishError = new Error('Hook onTestFinished() can only be called inside a test');
  let session = '';
  await expect(
    withSignedInApp((at) => {
      session = at.session;
      expect(existsSync(session)).toBe(true);
      return Promise.resolve('captured');
    }),
  ).resolves.toBe('captured');
  expect(state.finished).toHaveLength(0);
  expect(existsSync(session)).toBe(false);
  expect(state.browserClose).toHaveBeenCalled();
  expect(state.serverClose).toHaveBeenCalled();
});

it('an unexpected hook registration error still fails and closes the browser', async () => {
  state.finishError = new Error('unexpected runner fault');
  await expect(withSignedInApp(() => Promise.resolve())).rejects.toThrow('unexpected runner fault');
  expect(state.browserClose).toHaveBeenCalled();
});
