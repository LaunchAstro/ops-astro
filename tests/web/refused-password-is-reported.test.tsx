// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #1452: when the provider refuses a password on our own pages, the page tells
// the API, so repeated ones raise the failed sign-in alert. The report holds
// the email alone, waits for nothing and changes nothing the person sees.

import { afterEach, describe, expect, it } from 'vitest';
import { SignIn } from '../../apps/web/src/screens/SignIn.tsx';
import { signInAgainSession } from '../../apps/web/src/session/sign-in-again.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const GOTRUE = 'http://identity.invalid';
const EMAIL = 'mia@example.test';
const WRONG = 'PASSWORD-CANARY-not-the-password';
const REPORT = '/api/session/refused';

const nothing = (): void => {};
type Answer = () => Promise<Response>;
const answer =
  (status: number, body: unknown = {}): Answer =>
  async () =>
    await Promise.resolve(Response.json(body, { status }));
const REFUSED = answer(400, { error_description: 'Invalid login credentials' });
const noted: Answer = async () => await Promise.resolve(new Response(null, { status: 204 }));
const lost: Answer = async () => await Promise.reject(new TypeError('Failed to fetch'));
const never: Answer = async () => await new Promise<Response>(() => {});

/** The provider answers as `provider`, a report as `report`; every other call is refused. */
function network(provider: Answer, report: Answer = noted) {
  const toApi: { url: string; init: RequestInit }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url === `${GOTRUE}/token?grant_type=password`) return await provider();
    toApi.push({ url, init });
    return url === REPORT ? await report() : await answer(401)();
  };
  return { fetch, toApi, reports: () => toApi.filter((call) => call.url === REPORT) };
}

const live: Mounted[] = [];
afterEach(async () => {
  for (const view of live.splice(0)) await view.unmount(); // eslint-disable-line no-await-in-loop -- one act() at a time
});

async function open(fetch: typeof globalThis.fetch): Promise<Mounted> {
  const view = await mount(
    <SignIn
      gotrueUrl={GOTRUE}
      apiOrigin=""
      fetch={fetch}
      ended={null}
      build={null}
      onSignedIn={() => {}}
    />,
  );
  live.push(view);
  return view;
}

async function submit(view: Mounted): Promise<void> {
  await view.type('#signin-email', EMAIL);
  await view.type('#signin-password', WRONG);
  await view.click('form.signin__form button[type="submit"]');
  await settle();
}

const again = async (fetch: typeof globalThis.fetch) =>
  await signInAgainSession({
    gotrueUrl: GOTRUE,
    email: EMAIL,
    password: WRONG,
    route: { apiOrigin: '', fetch },
    businessKey: 'alpha',
    from: undefined,
    current: () => true,
    adopt: () => expect.fail('a refused password signed in'),
  });

describe('a password the provider refused', () => {
  it('five on the sign-in page are five reports, each holding the email and nothing else', async () => {
    const { fetch, toApi } = network(REFUSED);
    const view = await open(fetch);
    for (const _ of [1, 2, 3, 4, 5]) await submit(view); // eslint-disable-line no-await-in-loop -- one submit at a time
    expect(toApi.map((call) => call.url)).toEqual(Array.from({ length: 5 }, () => REPORT));
    for (const { init } of toApi) {
      expect(JSON.parse(String(init.body))).toStrictEqual({ email: EMAIL });
      expect(init).toMatchObject({ method: 'POST', credentials: 'omit', keepalive: true });
      const headers = new Headers(init.headers);
      expect(headers.get('x-ops-astro-csrf')).toBe('1');
      expect(headers.get('authorization')).toBeNull();
      expect(JSON.stringify([...headers, init.body])).not.toContain(WRONG);
    }
  });

  it.each([
    ['noted', noted],
    ['refused', answer(400)],
    ['lost', lost],
    ['never answered', never],
  ])('the page reads the same when the report is %s', async (_, report) => {
    const { fetch, reports } = network(REFUSED, report);
    const view = await open(fetch);
    await submit(view);
    expect(reports()).toHaveLength(1);
    expect(view.find('#signin-password-error')?.textContent).toBe('Invalid login credentials');
    expect(view.find('form.signin__form button[type="submit"]')?.textContent).toBe('Sign in');
    await submit(view);
    expect(reports()).toHaveLength(2);
  });
});

describe('a refused password away from the open page', () => {
  it('is reported when the page was left before the provider answered', async () => {
    let release = nothing;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetch, reports } = network(async () => {
      await gate;
      return await REFUSED();
    });
    const view = await open(fetch);
    await submit(view);
    await live.pop()?.unmount();
    expect(reports()).toEqual([]);
    release();
    await settle();
    expect(reports()).toHaveLength(1);
  });

  it('is reported from signing in again too, which does not wait for the report', async () => {
    const { fetch, reports } = network(REFUSED, never);
    expect(await again(fetch)).toMatchObject({ ok: false, because: 'Invalid login credentials' });
    expect(reports().map(({ init }) => init.body)).toEqual([JSON.stringify({ email: EMAIL })]);
  });
});

it.each([
  ['a password it accepted', answer(200, { access_token: 'token' })],
  ['too many attempts', answer(429)],
  ['a provider fault', answer(500)],
  ['no answer', lost],
])('nothing is reported for %s', async (_, provider) => {
  const { fetch, reports } = network(provider);
  await submit(await open(fetch));
  await again(fetch);
  expect(reports()).toEqual([]);
});
