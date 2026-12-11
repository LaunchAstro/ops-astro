// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useTaskDependencies } from '../../apps/web/src/data/board-live.ts';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import { tabRollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import { mount, unmountAll } from './perspective-support.tsx';

async function settle(ms = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('task vocabulary dependencies retain one floor supplied by their owning read', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const client = new OperationsClient({
    origin: '',
    businessKey: 'synthetic',
    signedIn: true,
    fetch: () => Promise.resolve(new Response(null, { status: 404 })),
  });
  let reads = 0;
  function Host() {
    const read = useRead({
      grantKey: 'reader',
      deps: [client],
      run: () => Promise.resolve({ ok: true as const, value: ++reads }),
      rollup: tabRollupFloor(),
    });
    useTaskDependencies(client, 'reader', read.refresh, 'admitted');
    return null;
  }
  const view = await mount(<Host />);
  await settle();
  expect(reads).toBe(1);
  await settle(30_000);
  expect(reads).toBe(2);
  await view.unmount();
});
