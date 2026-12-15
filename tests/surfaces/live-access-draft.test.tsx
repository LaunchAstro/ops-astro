// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AccessScreen } from '../../apps/web/src/screens/Access.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import * as live from '../../apps/web/src/data/live.ts';
import { mount, settle } from './mount.tsx';
import { ADA, access, heldAnswer, json, refusal } from './access-screen-world.tsx';

afterEach(() => {
  vi.restoreAllMocks();
});

function accountSignals() {
  const callbacks = new Map<string, Set<() => void>>();
  vi.spyOn(live, 'hubOf').mockReturnValue({
    downSince: null,
    watch: () => () => {},
    presence: () => () => {},
    follow: (topic, run) => {
      const each = callbacks.get(topic) ?? new Set();
      const invoke = () => run('changed');
      each.add(invoke);
      callbacks.set(topic, each);
      return () => {
        each.delete(invoke);
      };
    },
  });
  return callbacks;
}

for (const [section, field, permission] of [
  ['invite', 'name', { collection: 'access', action: 'share' }],
  ['credential', 'purpose', { collection: 'credential', action: 'write' }],
] as const) {
  it.each([
    ['permission removal', () => json({ ok: true, grants: [] })],
    ['refusal', () => refusal('SCOPE_NOT_GRANTED', 403)],
    ['outage', () => new Response(null, { status: 503 })],
  ] as const)(
    `a live account read keeps the ${section} input mounted until %s`,
    async (_outcome, withdraw) => {
      const callbacks = accountSignals();
      const pending = heldAnswer();
      let refreshing = false;
      const client = new OperationsClient({
        origin: '',
        businessKey: 'alpha',
        signedIn: true,
        fetch: (url) => {
          const path = String(url);
          if (path.endsWith('/session/capabilities'))
            return refreshing
              ? pending.promise
              : Promise.resolve(json({ ok: true, personId: ADA.personId, grants: [permission] }));
          if (path.endsWith('/access/read')) return Promise.resolve(json(access([ADA])));
          if (path.endsWith('/invitation/list'))
            return Promise.resolve(json({ ok: true, invitations: [] }));
          return Promise.resolve(new Response(null, { status: 503 }));
        },
      });
      const page = await mount(<AccessScreen client={client} grantKey="alpha:one" />);
      await settle();
      const selector = `[data-access="${section}"] [data-field="${field}"] input`;
      await page.type(selector, 'Keep this draft');
      const input = page.host.querySelector<HTMLInputElement>(selector);
      refreshing = true;
      await act(() => {
        for (const run of callbacks.get('account') ?? []) run();
      });
      await settle();
      expect(page.host.querySelector<HTMLInputElement>(selector)).toBe(input);
      expect(
        (page.host.querySelector<HTMLInputElement>(selector) as HTMLInputElement | null)?.value,
      ).toBe('Keep this draft');
      await act(() => {
        pending.resolve(withdraw());
      });
      await settle();
      expect(page.find(`[data-access="${section}"]`)).toBeNull();
      await page.unmount();
    },
  );
}

it('an access invalidation refreshes the grant sender and the credential list', async () => {
  const callbacks = accountSignals();
  let reads = 0;
  let credentials = 0;
  let name = ADA.name;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url) => {
      const path = String(url);
      if (path.endsWith('/session/capabilities'))
        return Promise.resolve(
          json({
            ok: true,
            personId: ADA.personId,
            grants: [{ collection: 'access', action: 'manage' }],
          }),
        );
      if (path.endsWith('/access/read')) {
        reads += 1;
        return Promise.resolve(json(access([{ ...ADA, name }])));
      }
      if (path.endsWith('/credential/list')) {
        credentials += 1;
        return Promise.resolve(json({ ok: true, credentials: [] }));
      }
      return Promise.resolve(new Response(null, { status: 503 }));
    },
  });
  const page = await mount(<AccessScreen client={client} grantKey="alpha:one" />);
  await settle();
  expect(page.host.textContent).toContain(ADA.name);
  expect(reads).toBe(1);
  expect(credentials).toBe(1);
  name = 'Updated teammate';
  await act(() => {
    for (const run of callbacks.get('access') ?? []) run();
  });
  await settle();
  expect(reads).toBe(2);
  expect(credentials).toBe(2);
  expect(page.host.textContent).toContain(name);
  await page.unmount();
});
