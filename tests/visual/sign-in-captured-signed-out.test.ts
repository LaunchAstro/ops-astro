// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { Browser, Page, Route } from 'playwright';
import { afterEach, expect, it, vi } from 'vitest';
import { captureBuiltPages } from './app-pages.ts';
import { HARBOUR } from './made-up-access.ts';
import { readPacket } from './packet.ts';
import { waitForPageContent } from './page-actions.ts';

const sessions = vi.hoisted(() => new Map<string, boolean>());
const app = {
  browser: {} as Browser,
  packet: readPacket(),
  app: new URL('http://127.0.0.1:5391'),
  session: 'made-up-session.json',
};

function context() {
  const routes: [string | RegExp, (route: Route) => Promise<void>][] = [];
  return {
    close: () => {},
    route: (pattern: string | RegExp, handle: (route: Route) => Promise<void>) => {
      routes.unshift([pattern, handle]);
    },
    async read(path: string, method = 'GET', body: unknown = {}) {
      const url = `http://127.0.0.1:5391${path}`;
      const match = routes.find(([pattern]) =>
        typeof pattern === 'string' ? matchesGlob(url, pattern) : pattern.test(url),
      );
      let answer: unknown;
      await match?.[1]({
        request: () => ({ url: () => url, method: () => method, postDataJSON: () => body }),
        fallback: () => {
          answer = 'fallback';
        },
        fulfill: (response: unknown) => {
          answer = response;
        },
      } as unknown as Route);
      return answer;
    },
  };
}
const contexts = new Map<boolean, ReturnType<typeof context>>();
afterEach(() => {
  contexts.clear();
  sessions.clear();
});

vi.mock('./capture.ts', () => ({
  openSide: (
    _browser: unknown,
    _packet: unknown,
    width: number,
    source: { session?: string; colorScheme: string },
  ) => {
    const side = context();
    contexts.set(source.session !== undefined, side);
    return { session: source.session, width, theme: source.colorScheme, context: side };
  },
  load: (
    side: { session?: string; width: number; theme: string },
    _packet: unknown,
    url: string,
  ) => {
    const path = new URL(url).pathname;
    sessions.set(`${path}@${side.width}-${side.theme}`, side.session !== undefined);
    let content = 'Loading';
    const waitFor = async () => {
      await setImmediate();
      content = 'Privacy policy';
    };
    return {
      locator: () => ({ getByText: () => ({ waitFor }) }),
      content: () => content,
      evaluate: () => ({
        scrollWidth: content === 'Loading' ? side.width : side.width + 170,
        clientWidth: side.width,
      }),
      close: () => {},
    };
  },
  shoot: async (page: Page) => [{ png: Buffer.from(await page.content()) }],
}));

it('captures loaded legal documents on both routes and gives explicit answers priority', async () => {
  const out = mkdtempSync(join(tmpdir(), 'legal-capture-'));
  const checked: string[] = [];
  try {
    const shots = await captureBuiltPages({
      ...app,
      widths: [390],
      themes: ['dark'],
      pages: ['agency:legal', 'agency:installation-legal'],
      answers: { 'legal/client-terms': { body: 'A specific answer' } },
      beforeCapture: waitForPageContent,
      afterCapture: async ({ name }) => {
        expect.soft(await readFile(join(out, `${name}.page.png`), 'utf8')).toBe('Privacy policy');
        checked.push(name);
      },
      out,
    });
    expect(shots.map((shot) => shot.overflow)).toEqual([170, 170]);
    expect(checked).toEqual(['agency:legal@390-dark', 'agency:installation-legal@390-dark']);
    const visitor = contexts.get(false)!;
    const member = contexts.get(true)!;
    expect(sessions.get('/legal/privacy-policy/@390-dark')).toBe(false);
    expect(sessions.get('/legal/alpha/privacy-policy/@390-dark')).toBe(false);
    await Promise.all(
      [visitor, member].map(async (side) => {
        expect(await side.read('/api/public/legal/privacy-policy')).toMatchObject({ status: 200 });
        expect(await side.read('/api/public/b/alpha/legal/data-handling')).toMatchObject({
          status: 200,
        });
        expect(await side.read('/api/public/legal/client-terms')).toMatchObject({
          body: JSON.stringify({ body: 'A specific answer' }),
        });
        expect(await side.read('/api/public/legal/privacy-policy', 'POST')).toBe('fallback');
      }),
    );
    const list = '/api/b/alpha/account/sessions/list';
    expect(await visitor.read(list, 'POST')).toBeUndefined();
    expect(await member.read(list, 'POST')).toMatchObject({ status: 200 });
    expect(await member.read(list)).toBe('fallback');
    expect(await member.read('/api/b/alpha/live?stream=board')).toEqual({ status: 503 });
    const website = { form: 'website_onboarding', clientId: HARBOUR.clientId };
    expect(await member.read('/api/b/alpha/questionnaire/get', 'POST', website)).toMatchObject({
      json: { questionnaire: { form: 'website_onboarding', offers: expect.any(Object) } },
    });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

it('MP-1-1 the sign-in page is captured signed out', async () => {
  const out = mkdtempSync(join(tmpdir(), 'sol-pr155-sign-in-'));
  try {
    await captureBuiltPages({
      ...app,
      widths: [1480, 900, 390],
      themes: ['light', 'dark'],
      out,
    });
    for (const width of [1480, 900, 390])
      for (const theme of ['light', 'dark']) {
        expect(
          sessions.get(`/sign-in@${width}-${theme}`),
          `the sign-in form needs a signed-out context at ${width}-${theme}`,
        ).toBe(false);
        expect(
          sessions.get(`/gallery/@${width}-${theme}`),
          `the gallery needs a signed-in context at ${width}-${theme}`,
        ).toBe(true);
      }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
