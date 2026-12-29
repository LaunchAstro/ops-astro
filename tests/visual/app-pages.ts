// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
/* oxlint-disable no-await-in-loop -- widths, themes and pages run one at a time,
   in order: one width and theme at a time, and each report line in a fixed order. */
//
// Every page the app registers, drawn in a real browser at each width in each
// theme: a picture file and its sideways scroll, for the width-and-theme
// report (MP-1-7) that MP-1-1's harness-captures test reads, with the regions
// the catalogue masks (`states.json`). Public pages draw signed out. Working
// pages use the made-up session and reads. The screen check compares the
// frame and route title. The page tests exercise the loaded content.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';
import { load, openSide, shoot, type Catalogue, type Side } from './capture.ts';
import { scrollMetrics } from './drift.ts';
import { HARBOUR } from './made-up-access.ts';
import { CONVERSATION_ID } from './made-up-agent.ts';
import { REVIEW_ID } from './made-up-review.ts';
import { answerMadeUp } from './made-up-api.ts';
import type { Packet, Theme } from './packet.ts';
import {
  addressOf,
  builtPages,
  intendedScreen,
  needsSession,
  overflowOf,
  type PageShot,
} from './report.ts';

// Read at run time, as report.ts reads it: the web app's own types sit outside this program.
const registry = new URL('../../apps/web/src/routes.ts', import.meta.url).href;
const { ROUTES } = (await import(registry)) as {
  ROUTES: Record<string, { title: string }>;
};

export { serveApp, madeUpSession, withSignedInApp, type SignedInApp } from './signed-in-app.ts';

/**
 * Route parameters for the records served by the visual fixtures.
 */
export const MADE_UP_PARAMS: Readonly<Record<string, string>> = {
  key: 'T-1',
  business: 'alpha',
  document: 'privacy-policy',
  conversation: CONVERSATION_ID,
  review: REVIEW_ID,
  client: HARBOUR.clientId,
};

/** A built page drawn at one width in one theme: `<page>@<width>-<theme>`. */
export type BuiltPage = {
  id: string;
  name: string;
  /** The address the page was loaded at, its route parameters filled from MADE_UP_PARAMS. */
  address: string;
  width: number;
  theme: Theme;
  page: Page;
};

/** The two sides of one width and theme: signed out and signed in. */
export type Sides = { signedOut: Side; signedIn: Side };

/** Loads one built page; a page that draws nothing is named, so a timed-out run says which. */
async function loadNamed(
  side: Side,
  packet: Packet,
  app: URL,
  id: string,
  address: string,
): ReturnType<typeof load> {
  try {
    return await load(side, packet, new URL(address, app).href);
  } catch (error) {
    throw new Error(`built page ${id} (${address}) drew nothing into #app`, { cause: error });
  }
}

/**
 * The portal preview needs a client grant. Its test entry grants access to
 * the made-up clients for these captures.
 */
const CLIENT_ENTRY = fileURLToPath(new URL('client-grant-entry.tsx', import.meta.url));

async function openClients(side: Side): Promise<void> {
  await side.context.route(/\/portal\/[^/]+\//u, async (route) => {
    if (route.request().resourceType() !== 'document') return await route.fallback();
    const response = await route.fetch();
    const body = (await response.text()).replace('/src/main.tsx', `/@fs${CLIENT_ENTRY}`);
    return await route.fulfill({ response, body });
  });
}

/**
 * Every built page (or only `pages`) at each width in each theme, each on the
 * side its route asks for (a public page signed out, a working page signed
 * in), handed to `visit`, then closed. A custom `route` supplies the signed-in
 * handlers and can override the public documents before the first page loads.
 */
export async function eachBuiltPage<T>(
  options: {
    browser: Browser;
    packet: Packet;
    app: URL;
    session: string;
    widths: readonly number[];
    themes: readonly Theme[];
    pages?: readonly string[] | undefined;
    route?: ((sides: Sides) => Promise<void>) | undefined;
  },
  visit: (built: BuiltPage) => Promise<T>,
): Promise<T[]> {
  const { packet, app } = options;
  const out: T[] = [];
  for (const width of options.widths) {
    for (const theme of options.themes) {
      await withSides(options, width, theme, async (sides) => {
        await answerMadeUp(sides.signedOut.context, 'public');
        if (options.route === undefined) await answerMadeUp(sides.signedIn.context);
        else await options.route(sides);
        await openClients(sides.signedIn);
        for (const id of options.pages ?? builtPages()) {
          const side = needsSession(id) ? sides.signedIn : sides.signedOut;
          const address = addressOf(id, MADE_UP_PARAMS) ?? '/';
          const name = `${id}@${String(width)}-${theme}`;
          try {
            const page = await loadNamed(side, packet, app, id, address);
            try {
              out.push(await visit({ id, name, address, width, theme, page }));
            } finally {
              await page.close();
            }
          } catch (error) {
            throw new Error(`capture ${name} (${address}) failed`, { cause: error });
          }
        }
      });
    }
  }
  return out;
}

/** Close each acquired context even if acquiring or closing the other one fails. */
async function withSides(
  options: { browser: Browser; packet: Packet; app: URL; session: string },
  width: number,
  theme: Theme,
  use: (sides: Sides) => Promise<void>,
): Promise<void> {
  const { browser, packet, app, session } = options;
  const signedOut = await openSide(browser, packet, width, { app, colorScheme: theme });
  try {
    const signedIn = await openSide(browser, packet, width, { app, session, colorScheme: theme });
    try {
      await use({ signedOut, signedIn });
    } finally {
      await signedIn.context.close();
    }
  } finally {
    await signedOut.context.close();
  }
}

export function captureBuiltPages(options: {
  browser: Browser;
  packet: Packet;
  app: URL;
  session: string;
  widths: readonly number[];
  themes: readonly Theme[];
  out: string;
  /** Only these pages (a ticket's own captures); every built page when not given. */
  pages?: readonly string[];
  /** Made-up answers to the app's reads, by the end of the read's address (`operations/read`). */
  answers?: Readonly<Record<string, unknown>>;
  /** Wait for the content this capture expects before taking the picture and measuring overflow. */
  beforeCapture?: (built: BuiltPage) => Promise<void>;
  /** Exercise controls after saving the original picture and measuring its overflow. */
  afterCapture?: (built: BuiltPage) => Promise<void>;
}): Promise<PageShot[]> {
  const { mask } = JSON.parse(
    readFileSync(new URL('states.json', import.meta.url), 'utf8'),
  ) as Catalogue;
  mkdirSync(options.out, { recursive: true });
  const route = async (sides: Sides): Promise<void> => {
    // Made-up reads first; a page's own answers are routed after, so they are asked first.
    await answerMadeUp(sides.signedIn.context);
    for (const side of [sides.signedOut, sides.signedIn]) await answer(side, options.answers ?? {});
  };
  return eachBuiltPage({ ...options, route }, async (built) => {
    const { id, name, width, theme, page } = built;
    await options.beforeCapture?.(built);
    // The intended screen is checked before the picture counts.
    const drew = await page.evaluate(screenOf);
    const wrongScreen = wrongScreenOf(id, drew, await page.evaluate(pageTitle));
    const [shot] = await shoot(page, name, { page: 'viewport' }, mask);
    const overflow = overflowOf(await page.evaluate(scrollMetrics));
    const picture = shot === undefined ? null : join(options.out, `${name}.page.png`);
    if (shot !== undefined && picture !== null) writeFileSync(picture, shot.png);
    await options.afterCapture?.(built);
    const wrong = wrongScreen === undefined ? {} : { wrongScreen };
    return { page: id, width, theme, picture, overflow, ...wrong };
  });
}

/**
 * Why a built page's capture drew another screen than its own, or undefined
 * when it drew its own: its intended screen, and for the page itself, its own
 * route's title, in the app's top bar or in the heading of a page with no shell.
 */
function wrongScreenOf(id: string, drew: string, titled: string | null): string | undefined {
  const intended = intendedScreen(id);
  if (drew !== intended) return `drew ${drew}, not ${intended}`;
  const own = ROUTES[id]?.title ?? null;
  if (drew === 'the page' && titled !== own) {
    return `drew the page titled ${String(titled)}, not ${String(own)}`;
  }
  return undefined;
}

/** Each read named answers its made-up body; a route added last is asked first. */
export async function answer(
  side: Side,
  answers: Readonly<Record<string, unknown>>,
): Promise<void> {
  for (const [read, body] of Object.entries(answers)) {
    await side.context.route(`**/api/**/${read}`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }),
    );
  }
}

/** Which screen the app drew: its sign-in form, a gate, its server error, or the page itself. */
export function screenOf(): string {
  if (document.querySelector('main[data-screen="sign-in"]') !== null) return 'the sign-in form';
  // main.tsx draws one bare paragraph when it cannot reach the server.
  const bare = document.querySelector('#app > p:only-child')?.textContent ?? '';
  if (bare.includes('cannot reach its server')) return 'the server error';
  const title = document.querySelector('.readstate .empty__title')?.textContent ?? '';
  if (title.startsWith('You are already signed in')) return 'the already-signed-in gate';
  if (title.startsWith('No screen is registered')) return 'the not-found gate';
  // The page itself is the app's: its shell draws the route's title in the top
  // bar, and a page that stands alone names it in its own heading. Anything
  // else served at the address (a gallery, a stray document) is not.
  const titled = '.shell .topbar__default-title, main.signin[data-alone] > h1';
  return document.querySelector(titled) === null ? 'a document that is not the app' : 'the page';
}

/**
 * The route title the page names: in the app's top bar, or in its own heading
 * when it stands alone with no shell. Null when neither is drawn.
 */
export function pageTitle(): string | null {
  const titled = '.shell .topbar__default-title, main.signin[data-alone] > h1';
  return document.querySelector(titled)?.textContent ?? null;
}
