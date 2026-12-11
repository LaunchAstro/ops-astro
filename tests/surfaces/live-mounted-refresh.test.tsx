// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { ActivationHistory } from '../../apps/web/src/screens/settings/triggers-history.tsx';
import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { mount, settle } from './mount.tsx';
import { useLiveRefresh } from '../../apps/web/src/data/live-refresh.ts';
import { useHeldKeys, useAnsweredKeys } from '../../apps/web/src/data/held-keys.ts';
import { usePreferences } from '../../apps/web/src/data/use-preferences.ts';
import * as live from '../../apps/web/src/data/live.ts';
import * as floor from '../../apps/web/src/data/rollup-floor.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';

afterEach(() => vi.restoreAllMocks());

function signals() {
  const callbacks = new Map<string, Set<() => void>>();
  const floors = new Set<() => void>();
  vi.spyOn(live, 'hubOf').mockReturnValue({
    follow: (topic, callback) => {
      const set = callbacks.get(topic) ?? new Set();
      const tell = () => callback('changed');
      set.add(tell);
      callbacks.set(topic, set);
      return () => {
        set.delete(tell);
      };
    },
    watch: () => () => {},
    presence: () => () => {},
    downSince: null,
  });
  vi.spyOn(floor, 'tabRollupFloor').mockReturnValue({
    follow: (tell) => {
      floors.add(tell);
      return () => {
        floors.delete(tell);
      };
    },
  });
  return {
    callbacks,
    floors,
    emit: (topic: string) => {
      for (const tell of callbacks.get(topic) ?? []) tell();
    },
    tick: () => {
      for (const tell of floors) tell();
    },
  };
}

const clientOf = () =>
  new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: () => Promise.resolve(new Response('{}')),
  });

it('a mounted refresh coalesces a floor and signal and retires queued callbacks on owner change', async () => {
  const bus = signals();
  const client = clientOf();
  const calls: string[] = [];
  function Screen({ owner }: { readonly owner: string }) {
    const [count, setCount] = useState(0);
    useLiveRefresh(client, owner, 'account', () => {
      calls.push(owner);
      setCount((n) => n + 1);
    });
    return <p>{count}</p>;
  }
  const view = await mount(<Screen owner="one" />);
  await act(() => {
    bus.emit('account');
    bus.tick();
  });
  expect(calls).toEqual(['one']);
  const old = [...(bus.callbacks.get('account') ?? [])];
  await view.render(<Screen owner="two" />);
  await act(() => {
    for (const tell of old) tell();
  });
  expect(calls).toEqual(['one']);
  await act(() => {
    bus.emit('account');
  });
  expect(calls).toEqual(['one', 'two']);
  await view.unmount();
  expect(bus.floors.size).toBe(0);
  expect(bus.callbacks.get('account')?.size).toBe(0);
});

it('a remote preference refresh preserves a newer optimistic local save while updating other keys', async () => {
  const bus = signals();
  const client = clientOf();
  let resolveRead:
    | ((answer: {
        readonly ok: true;
        readonly value: { readonly preferences: Record<string, unknown> };
      }) => void)
    | undefined;
  let initial = true;
  vi.spyOn(client, 'read').mockImplementation(async () => {
    if (initial) {
      initial = false;
      return { ok: true, value: { preferences: { size: 1, theme: 'light' } } };
    }
    return await new Promise((resolve) => {
      resolveRead = resolve;
    });
  });
  vi.spyOn(client, 'mutate').mockResolvedValue({ ok: true, value: { ok: true } });
  function Screen() {
    const prefs = usePreferences(client, 'alpha:p');
    return (
      <>
        <p>{JSON.stringify(prefs.preferences)}</p>
        <button onClick={() => prefs.save('size', 9)}>Save</button>
      </>
    );
  }
  const view = await mount(<Screen />);
  await act(() => {
    bus.emit('account');
  });
  expect(resolveRead).toBeDefined();
  await view.click('button');
  await act(() => {
    resolveRead?.({ ok: true, value: { preferences: { size: 2, theme: 'dark' } } });
  });
  await settle();
  expect(view.text()).toContain('"size":9');
  expect(view.text()).toContain('"theme":"dark"');
  await view.unmount();
});

it('remote capability changes refresh both the frame and its answered-key consumers', async () => {
  const bus = signals();
  const client = clientOf();
  let grants = [{ collection: 'access', action: 'manage' }];
  vi.spyOn(client, 'read').mockImplementation(() =>
    Promise.resolve({ ok: true, value: { grants } }),
  );
  function Screen() {
    const keys = useHeldKeys(client, true);
    const answered = useAnsweredKeys(client);
    return (
      <p>
        {JSON.stringify([
          keys === null ? null : [...keys],
          answered === null ? null : [...answered],
        ])}
      </p>
    );
  }
  const view = await mount(<Screen />);
  await settle();
  expect(view.text()).toContain('access:manage');
  grants = [];
  await act(() => {
    bus.emit('account');
  });
  await settle();
  expect(view.text()).toBe('[[],[]]');
  await view.unmount();
});

it('automation invalidation refreshes the loaded history window using fresh cursors', async () => {
  const bus = signals();
  const client = clientOf();
  let revision = 0;
  const reads: unknown[] = [];
  vi.spyOn(client, 'read').mockImplementation((_name, body) => {
    reads.push(body);
    const cursor = 'cursor' in body ? body['cursor'] : undefined;
    const old = cursor !== undefined;
    return Promise.resolve({
      ok: true,
      value: {
        entries: [
          {
            kind: 'change',
            id: `${revision}:${old ? 'old' : 'new'}`,
            at: '2026-12-01T00:00:00Z',
            command: 'activation.change',
            actorName: old ? `Earlier ${revision}` : `Recent ${revision}`,
            actorKind: 'person',
          },
        ],
        next: old ? null : `cursor-${revision}`,
      },
    });
  });
  const view = await mount(<ActivationHistory client={client} activationId="activation-one" />);
  await settle();
  await view.click('[data-control="history-older"]');
  expect(view.text()).toContain('Earlier 0');
  revision = 1;
  await act(() => {
    bus.emit('automation');
  });
  await settle();
  expect(view.text()).toContain('Recent 1');
  expect(view.text()).toContain('Earlier 1');
  expect(reads.slice(-2)).toEqual([
    { activationId: 'activation-one' },
    { activationId: 'activation-one', cursor: 'cursor-1' },
  ]);
  await view.unmount();
});
