// SPDX-License-Identifier: AGPL-3.0-only
//
// A built page's capture counts only when the address drew that page: the
// app's own shell under the route's own title, or a page that stands alone
// under its own heading. Another of the app's screens served at the address
// (the component gallery at /projects/), or a document that is not the app at
// all, is a wrong screen, never the page. The browser is a stand-in: each
// document is drawn in jsdom and read by the same functions the capture runs
// in Chromium.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error -- jsdom ships no declarations; this proof only reads its DOM document
import { JSDOM } from 'jsdom';
import type { Browser } from 'playwright';
import { afterEach, expect, it, vi } from 'vitest';
import { captureBuiltPages } from './app-pages.ts';
import { readPacket } from './packet.ts';

vi.mock('./capture.ts', () => ({
  openSide: () => ({ context: { close: () => {}, route: async () => {} } }),
  // The page answers each `evaluate` by running it against the served document.
  load: () => ({ evaluate: (read: () => unknown) => read(), close: () => {} }),
  shoot: () => [{ png: Buffer.from('capture stub') }],
}));

/** The app's shell, its top bar naming `title`, around `body`. */
const shell = (title: string, body: string): string =>
  `<div id="app"><div class="shell"><header class="topbar"><div class="topbar__title">` +
  `<h1 class="t-title"><span class="topbar__default-title">${title}</span>` +
  `<span class="topbar__record-title"></span></h1></div></header><main>${body}</main></div></div>`;

let dom: { window: { document: Document; close: () => void } } | undefined;
afterEach(() => {
  vi.unstubAllGlobals();
  dom?.window.close();
  dom = undefined;
});

/** A page that stands alone, with no shell, headed `title`, as the signed-out frame draws it. */
const alone = (title: string): string =>
  `<div id="app"><main class="signin" data-alone=""><h1 class="visually-hidden">${title}</h1>` +
  `<div class="signin__form"><section class="card"></section></div></main></div>`;

/** The sign-in page, whose form shares its class with the page that stands alone. */
const SIGN_IN =
  `<div id="app"><main class="signin" data-screen="sign-in"><form class="signin__form card">` +
  `<h1 class="card__title">Sign in</h1></form></main></div>`;

/** What one page's capture reports when `html` is what its address drew. */
async function capturedFrom(id: string, html: string) {
  dom?.window.close();
  dom = new JSDOM(html) as typeof dom;
  vi.stubGlobal('document', dom?.window.document);
  const out = mkdtempSync(join(tmpdir(), 'wrong-screen-capture-'));
  try {
    const [shot] = await captureBuiltPages({
      browser: {} as Browser,
      packet: readPacket(),
      app: new URL('http://127.0.0.1:5391'),
      session: 'made-up-session.json',
      widths: [390],
      themes: ['light'],
      out,
      pages: [id],
    });
    return shot;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const projectsCapturedFrom = (html: string) => capturedFrom('agency:projects-board', html);

it('the Projects board drawn under its own title counts as the page', async () => {
  // The board's route has been titled Tasks since #2344.
  const shot = await projectsCapturedFrom(shell('Tasks', '<table></table>'));
  expect(shot?.wrongScreen).toBeUndefined();
});

it('the component gallery drawn at the Projects address is a wrong screen', async () => {
  const shot = await projectsCapturedFrom(
    shell('Component gallery', '<section class="gallery"></section>'),
  );
  expect(shot?.wrongScreen).toBe('drew the page titled Component gallery, not Tasks');
});

it('a document that is not the app, at the Projects address, is a wrong screen', async () => {
  const shot = await projectsCapturedFrom(
    '<div id="app"><section class="gallery"><h2>Buttons</h2></section></div>',
  );
  expect(shot?.wrongScreen).toBe('drew a document that is not the app, not the page');
});

/** The pages a person reaches from a mailed link or a forgotten password, by their titles. */
const ALONE = [
  ['agency:enrol', 'Accept your invitation'],
  ['agency:password', 'Set your password'],
  ['agency:forgot-password', 'Forgot password'],
] as const;

it.each(ALONE)('%s standing alone under its own heading counts as the page', async (id, title) => {
  const shot = await capturedFrom(id, alone(title));
  expect(shot?.wrongScreen).toBeUndefined();
});

it.each(ALONE)(
  'another page, sign-in or a stray document at %s is a wrong screen',
  async (id, title) => {
    const other = title === 'Forgot password' ? 'Set your password' : 'Forgot password';
    const another = await capturedFrom(id, alone(other));
    expect(another?.wrongScreen).toBe(`drew the page titled ${other}, not ${title}`);
    const signIn = await capturedFrom(id, SIGN_IN);
    expect(signIn?.wrongScreen).toBe('drew the sign-in form, not the page');
    const stray = await capturedFrom(id, `<main><h1>${title}</h1></main>`);
    expect(stray?.wrongScreen).toBe('drew a document that is not the app, not the page');
  },
);

it('a page standing alone at the Projects address is a wrong screen', async () => {
  const shot = await projectsCapturedFrom(alone('Set your password'));
  expect(shot?.wrongScreen).toBe('drew the page titled Set your password, not Tasks');
});
