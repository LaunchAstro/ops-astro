// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The page a first-password link opens. It takes the token from the fragment
// once and clears it from the address bar and the history entry before it
// draws or asks anything. The person types the password twice; two that
// differ, or one outside 12 to 72 bytes, send nothing. Setting sends the
// token and the password alone to `POST /api/password/set`, then says to sign
// in. Every link that cannot be used reads alike, whatever the answer's code,
// and nothing on the page repeats the token or the password.

import { afterEach, expect, it } from 'vitest';
import { PasswordSetScreen } from '../../apps/web/src/screens/PasswordSet.tsx';
import { mount, settle } from '../surfaces/mount.tsx';

const TOKEN = 'planted_token_planted_token_planted_token_00';
const PASSWORD = 'a made-up password 5c1f';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

interface Seen {
  readonly url: string;
  readonly body: string;
}

function answering(status: number, seen: Seen[], said = '{}') {
  return (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), body: String(init?.body) });
    return await Promise.resolve(new Response(said, { status }));
  }) as typeof globalThis.fetch;
}

async function arrive(status: number, said = '{}') {
  window.history.replaceState({ at: 0 }, '', `/password/#${TOKEN}`);
  const seen: Seen[] = [];
  const view = await mount(
    <PasswordSetScreen
      path={`/password/#${TOKEN}`}
      apiOrigin=""
      fetch={answering(status, seen, said)}
      tab={{ location: window.location, history: window.history }}
    />,
  );
  await settle();
  return { view, seen };
}

async function setTwice(
  view: Awaited<ReturnType<typeof mount>>,
  first: string,
  second: string = first,
): Promise<void> {
  await view.type('[data-screen="password-set"] input[name="password"]', first);
  await view.type('[data-screen="password-set"] input[name="again"]', second);
  await view.click('[data-screen="password-set"] button');
  await settle();
}

it('clears the token from the address and the history entry, and never shows it', async () => {
  const { view } = await arrive(200);
  expect(window.location.href).not.toContain(TOKEN);
  expect(JSON.stringify(window.history.state)).not.toContain(TOKEN);
  expect(view.text()).not.toContain(TOKEN);
  expect(view.all('input[type="password"]')).toHaveLength(2);
  await view.unmount();
});

it('sends the token and the password alone, then says to sign in', async () => {
  const { view, seen } = await arrive(200, '{"passwordSet":true}');
  await setTwice(view, PASSWORD);
  expect(seen).toStrictEqual([
    { url: '/api/password/set', body: JSON.stringify({ token: TOKEN, password: PASSWORD }) },
  ]);
  expect(view.find('[data-outcome="set"]')).not.toBeNull();
  expect(view.find('a[href]')?.getAttribute('href')).toMatch(/sign-in/u);
  expect(view.text()).not.toContain(PASSWORD);
  await view.unmount();
});

it('sends nothing for two passwords that differ or one too short', async () => {
  const { view, seen } = await arrive(200);
  await setTwice(view, PASSWORD, `${PASSWORD}x`);
  expect(view.find('[data-problem="differ"]')).not.toBeNull();
  await setTwice(view, 'short');
  expect(view.find('[data-problem="length"]')).not.toBeNull();
  expect(seen).toStrictEqual([]);
  await view.unmount();
});

it('reads every unusable link alike, whatever the code', async () => {
  for (const [status, code] of [
    [401, 'RESET_LINK_INVALID'],
    [400, 'RESET_MALFORMED'],
    [413, 'RESET_TOO_LARGE'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one arrival at a time
    const { view } = await arrive(status, JSON.stringify({ code }));
    // oxlint-disable-next-line no-await-in-loop
    await setTwice(view, PASSWORD);
    expect(view.find('[data-outcome="invalid"]'), code).not.toBeNull();
    // oxlint-disable-next-line no-await-in-loop
    await view.unmount();
  }
});

it('says what to do for a refused password, a login that needs support, and a fault', async () => {
  for (const [status, code, outcome] of [
    [422, 'RESET_PASSWORD_REFUSED', 'refused'],
    [400, 'PASSWORD_INVALID', 'refused'],
    [403, 'RESET_NEEDS_SUPPORT', 'support'],
    [503, 'RESET_UNAVAILABLE', 'failed'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one arrival at a time
    const { view } = await arrive(status, JSON.stringify({ code }));
    // oxlint-disable-next-line no-await-in-loop
    await setTwice(view, PASSWORD);
    expect(view.find(`[data-outcome="${outcome}"]`), code).not.toBeNull();
    // oxlint-disable-next-line no-await-in-loop
    await view.unmount();
  }
});

it('reads an address with no token as an unusable link and asks nothing', async () => {
  window.history.replaceState(null, '', '/password/');
  const seen: Seen[] = [];
  const view = await mount(
    <PasswordSetScreen
      path="/password/"
      apiOrigin=""
      fetch={answering(200, seen)}
      tab={{ location: window.location, history: window.history }}
    />,
  );
  await settle();
  expect(view.find('[data-outcome="invalid"]')).not.toBeNull();
  expect(seen).toStrictEqual([]);
  await view.unmount();
});

it('says why 40 accented letters are too long, and takes 36 of them', async () => {
  const { view, seen } = await arrive(200, '{"passwordSet":true}');
  await setTwice(view, 'é'.repeat(40));
  expect(view.find('[data-problem="length"]')?.textContent).toMatch(
    /Accented letters.*count as two or more/u,
  );
  expect(seen).toStrictEqual([]);
  await setTwice(view, 'é'.repeat(36));
  expect(seen).toHaveLength(1);
  await view.unmount();
});
