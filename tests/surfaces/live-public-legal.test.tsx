// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { mount, settle } from './mount.tsx';
import { LegalScreen } from '../../apps/web/src/screens/Legal.tsx';
import { publicLegalLive } from '../../apps/web/src/data/public-legal-live.ts';
import * as live from '../../apps/web/src/data/live.ts';
import * as floor from '../../apps/web/src/data/rollup-floor.ts';

afterEach(() => vi.restoreAllMocks());

function busOf() {
  const listeners = new Set<() => void>();
  const floors = new Set<() => void>();
  vi.spyOn(live, 'hubOf').mockReturnValue({
    follow: (topic, callback) => {
      expect(topic).toBe('legal');
      const tell = () => callback('changed');
      listeners.add(tell);
      return () => {
        listeners.delete(tell);
      };
    },
    presence: () => () => {},
    watch: () => () => {},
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
  return { listeners, floors };
}

it('latest public legal refreshes on publication and floor while a pinned document subscribes to neither', async () => {
  const bus = busOf();
  let version = 1;
  const read = vi.fn(() =>
    Promise.resolve(
      Response.json({
        version: `v${version}`,
        body: `Published ${version}`,
        publishedAt: '2026-12-01T00:00:00Z',
      }),
    ),
  );
  const props = {
    from: 'installation' as const,
    document: 'privacy-policy',
    query: '',
    apiOrigin: '',
    read,
  };
  const view = await mount(<LegalScreen {...props} />);
  await settle();
  expect(view.text()).toContain('Published 1');
  version = 2;
  await act(async () => {
    for (const tell of bus.listeners) tell();
    await Promise.resolve();
  });
  await settle();
  expect(view.text()).toContain('Published 2');
  version = 3;
  await act(async () => {
    for (const tell of bus.floors) tell();
    await Promise.resolve();
  });
  await settle();
  expect(view.text()).toContain('Published 3');
  await view.render(<LegalScreen {...props} query="?version=v3&digest=kept" />);
  await settle();
  expect(bus.listeners.size).toBe(0);
  expect(bus.floors.size).toBe(0);
  const before = read.mock.calls.length;
  version = 4;
  await settle();
  expect(read.mock.calls.length).toBe(before);
  expect(view.text()).toContain('Published 3');
  await view.unmount();
});

it('public admission uses only the document route and sends no credentials or inherited headers', async () => {
  const read = vi.fn(() => Promise.resolve(new Response(null, { status: 404 })));
  const client = publicLegalLive('/api/public/example/legal/privacy-policy', read);
  const abort = new AbortController();
  const answer = await client.live?.('realtime', {
    method: 'POST',
    headers: { authorization: 'not-a-real-token' },
    signal: abort.signal,
    body: '{"topics":["legal"]}',
  });
  expect(answer).toBe('no-channel');
  expect(read).toHaveBeenCalledWith('/api/public/example/legal/privacy-policy/live/realtime', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'omit',
    body: '{"topics":["legal"]}',
    signal: abort.signal,
  });
});
