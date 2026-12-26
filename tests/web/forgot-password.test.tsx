// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { ForgotPasswordScreen } from '../../apps/web/src/screens/ForgotPassword.tsx';
import { mount, settle } from '../surfaces/mount.tsx';

it('requests one link without credentials and gives no account-specific answer', async () => {
  const heard: RequestInit[] = [];
  const view = await mount(
    <ForgotPasswordScreen
      apiOrigin=""
      fetch={
        (async (url, init) => {
          expect(url).toBe('/api/password/request');
          heard.push(init!);
          return await Promise.resolve(new Response('{"requested":true}', { status: 200 }));
        }) as typeof fetch
      }
    />,
  );
  await view.type('input[type="email"]', 'person@example.test');
  await view.click('button');
  await settle();
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    body: '{"email":"person@example.test"}',
  });
  expect(view.text()).toContain('If this address has an eligible login');
  expect(view.text()).toContain('authenticator');
  expect(view.text()).not.toContain('person@example.test');
  expect(view.find('a[href="/sign-in"]')).not.toBeNull();
  await view.unmount();
});

it('keeps the address for retry when the service cannot accept the request', async () => {
  const view = await mount(
    <ForgotPasswordScreen
      apiOrigin=""
      fetch={
        (async () => await Promise.resolve(new Response('{}', { status: 503 }))) as typeof fetch
      }
    />,
  );
  await view.type('input[type="email"]', 'person@example.test');
  await view.click('button');
  await settle();
  expect(view.text()).toContain('Try again');
  expect((view.find('input') as HTMLInputElement | null)?.value).toBe('person@example.test');
  await view.unmount();
});

it.each([
  [400, 'RESET_MALFORMED'],
  [413, 'RESET_TOO_LARGE'],
])(
  'names an address the route cannot read, %i, and says nothing of a login',
  async (status, code) => {
    const view = await mount(
      <ForgotPasswordScreen
        apiOrigin=""
        fetch={
          (async () =>
            await Promise.resolve(
              new Response(JSON.stringify({ code }), { status }),
            )) as typeof fetch
        }
      />,
    );
    await view.type('input[type="email"]', 'sam@localhost');
    await view.click('button');
    await settle();
    const said = view.find('[role="alert"]')?.textContent ?? '';
    expect(said).toContain('not a complete email address');
    expect(said).not.toMatch(/try again|login|account/iu);
    expect((view.find('input') as HTMLInputElement | null)?.value).toBe('sam@localhost');
    await view.unmount();
  },
);
