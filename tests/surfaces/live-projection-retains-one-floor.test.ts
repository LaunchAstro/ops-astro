// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, expect, it, vi } from 'vitest';
import { createLiveHub, FLOOR_MS } from '../../apps/web/src/data/live.ts';

afterEach(() => vi.useRealTimers());

it('a projection keeping its own floor still hears live changes and withdrawal but skips the hub floor', async () => {
  vi.useFakeTimers();
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let reachable = false;
  const hub = createLiveHub(
    async () =>
      reachable
        ? new ReadableStream({
            start(c) {
              stream = c;
            },
          })
        : null,
    { visible: () => true },
  );
  const projected = vi.fn();
  const ordinary = vi.fn();
  const stopProjected = Reflect.apply(hub.follow.bind(hub), null, [
    'docs',
    projected,
    { floor: false },
  ]) as () => void;
  const stopOrdinary = hub.follow('docs', ordinary);
  await vi.advanceTimersByTimeAsync(FLOOR_MS);
  expect(projected).not.toHaveBeenCalled();
  expect(ordinary).toHaveBeenCalledOnce();
  reachable = true;
  await vi.advanceTimersByTimeAsync(FLOOR_MS);
  stream?.enqueue(new TextEncoder().encode('event: invalidate\ndata: docs\n\n'));
  await vi.advanceTimersByTimeAsync(0);
  expect(projected).toHaveBeenLastCalledWith('changed');
  stream?.enqueue(new TextEncoder().encode('event: closed\ndata: docs\n\n'));
  await vi.advanceTimersByTimeAsync(0);
  expect(projected).toHaveBeenLastCalledWith('closed');
  stopProjected();
  stopOrdinary();
  await vi.advanceTimersByTimeAsync(0);
});
