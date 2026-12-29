// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings, General: the Keys card has no inner space of its own, so each line
// of words in it brings its own, the same as the triggers' lines below it. The
// app's stylesheet is read as it ships.

import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { KeysPanel } from '../../apps/web/src/screens/settings/keys.tsx';
import { TriggersPanel } from '../../apps/web/src/screens/settings/triggers.tsx';
import { json } from './json-response.ts';
import { mount, type Mounted } from './mount.tsx';

// The spacing tokens live in another sheet, so the two steps these lines use
// are written here as made-up lengths, told apart by their size.
const SHEET = readFileSync('apps/web/src/styles/6-slice.css', 'utf8')
  .replaceAll('var(--s-4)', '4px')
  .replaceAll('var(--s-5)', '5px');

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const tick = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

/** An answer that never comes. */
const never = async (): Promise<Response> =>
  await new Promise<Response>(() => {
    // It waits for as long as the case runs.
  });

const clientOf = (answer: (url: string) => Promise<Response>): OperationsClient =>
  new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: ((url: string | URL) => answer(String(url))) as typeof globalThis.fetch,
  });

async function drawn(client: OperationsClient): Promise<Mounted> {
  mounted = await mount(
    <>
      <style>{SHEET}</style>
      <KeysPanel client={client} />
      <TriggersPanel client={client} />
    </>,
  );
  await tick();
  return mounted;
}

function inset(page: Mounted, selector: string): { margin: string; padding: string } {
  const line = page.host.querySelector(selector);
  if (line === null) throw new Error(`nothing matches ${selector}`);
  const { margin, padding } = getComputedStyle(line);
  return { margin, padding };
}

/** The Keys line has the triggers' line's space, and that line has some. */
function standsInLine(page: Mounted, keys: string, triggers: string): void {
  expect(inset(page, triggers).padding).toBe('4px 5px');
  expect(inset(page, keys)).toEqual(inset(page, triggers));
}

it('"Reading keys…" has the inner space of "Reading triggers…"', async () => {
  const page = await drawn(clientOf(never));
  const keys = '[data-settings="keys"] > p';
  const triggers = '[data-settings="triggers"] > p';
  expect(page.host.querySelector(keys)?.textContent).toBe('Reading keys…');
  expect(page.host.querySelector(triggers)?.textContent).toBe('Reading triggers…');
  standsInLine(page, keys, triggers);
});

it("the line that says the keys can't be read has the inner space of the triggers' own", async () => {
  const page = await drawn(
    clientOf(async () => await Promise.reject<Response>(new TypeError('no connection'))),
  );
  standsInLine(
    page,
    '[data-settings="keys"] > [role="status"]',
    '[data-settings="triggers"] > [role="status"]',
  );
});

it('the refusal after a change to a key has the inner space of a line in its card', async () => {
  const page = await drawn(
    clientOf(async (url) => {
      if (url.endsWith('/secret/list')) return json({ ok: true, canChange: true, secrets: [] });
      if (url.endsWith('/secret/set')) return new Response('', { status: 500 });
      return await never();
    }),
  );
  await page.type('#key-name', 'made-up.key');
  await page.type('[data-settings="key-value"]', 'made-up-value');
  await page.click('[data-settings="keys"] button[type="submit"]');
  await tick();
  standsInLine(page, '[data-settings="keys-refusal"]', '[data-settings="triggers"] > p');
});
