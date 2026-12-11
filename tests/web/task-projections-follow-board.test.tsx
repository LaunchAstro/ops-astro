// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { MapsScreen } from '../../apps/web/src/screens/Maps.tsx';
import { DeletedTasks } from '../../apps/web/src/screens/projects/DeletedTasks.tsx';
import { WorkLog } from '../../apps/web/src/screens/projects/WorkLog.tsx';
import { FrontierView } from '../../apps/web/src/screens/map/Frontier.tsx';
import { SearchPalette } from '../../apps/web/src/search.tsx';
import { useTaskDependencies, useBoardProjectionRead } from '../../apps/web/src/data/board-live.ts';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import type { RollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import type { MapListResult } from '../../packages/core-wire/src/index.ts';
import { tabRollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import { mount, unmountAll } from './perspective-support.tsx';
import { FIRST, SECOND, drawn } from './work-log-stand-in.tsx';
import { MAP } from './one-made-up-map.tsx';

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

function streamResponse(start: (controller: ReadableStreamDefaultController<Uint8Array>) => void) {
  return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start })));
}

function world(reply?: (path: string, init?: RequestInit) => Promise<Response> | undefined) {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const state = { changed: false, reads: [] as string[], searches: [] as string[], streams: 0 };
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'synthetic',
    signedIn: true,
    fetch: (input, init) => {
      const path = String(input);
      if (path.includes('/live?')) {
        state.streams += 1;
        return streamResponse((controller) => {
          stream = controller;
        });
      }
      state.reads.push(path);
      const custom = reply?.(path, init);
      if (custom !== undefined) return custom;
      const title = state.changed ? 'Changed task' : 'Original task';
      let body: unknown = { ok: true, preferences: {} };
      if (path.endsWith('/map/list')) body = { ok: true, maps: [{ id: 'map', key: 'T-1', title }] };
      if (path.endsWith('/task/bin')) body = { ok: true, bin: [], more: false };
      if (path.endsWith('/map/frontier'))
        body = { ok: true, frontier: [{ ...MAP.tickets[0], title }], fog: [] };
      if (path.endsWith('/task/ledger')) body = { ok: true, days: [], earlier: false };
      if (path.endsWith('/task/search')) {
        state.searches.push((JSON.parse(String(init?.body)) as { query: string }).query);
        body = { ok: true, hits: [{ id: 'task', key: 'T-2', title }] };
      }
      return Promise.resolve(Response.json(body));
    },
  });
  return {
    client,
    state,
    signal: async (name = 'invalidate') => {
      await act(() => {
        stream?.enqueue(new TextEncoder().encode(`event: ${name}\ndata: board\n\n`));
      });
      await settle();
    },
  };
}

it('map list, frontier, deleted tasks and ledger share BOARD, ignore inbox and retain their floor', async () => {
  const w = world();
  const view = await mount(
    <>
      <MapsScreen client={w.client} grantKey="reader" rollup={tabRollupFloor()} />
      <DeletedTasks client={w.client} grantKey="reader" />
      <WorkLog client={w.client} grantKey="reader" navigate={() => {}} />
      <FrontierView
        client={w.client}
        grantKey="reader"
        map={MAP}
        filters={{ text: '', type: '' }}
      />
    </>,
  );
  await settle();
  expect(w.state.streams).toBe(1);
  const endpoints = ['/map/list', '/task/bin', '/task/ledger', '/map/frontier'];
  const counts = () =>
    endpoints.map((tail) => w.state.reads.filter((path) => path.endsWith(tail)).length);
  expect(counts()).toEqual([1, 1, 1, 1]);
  await w.signal('inbox');
  expect(counts()).toEqual([1, 1, 1, 1]);
  w.state.changed = true;
  await w.signal();
  expect(counts()).toEqual([2, 2, 2, 2]);
  expect(view.text()).toContain('Changed task');
  await settle(30_000);
  expect(counts()).toEqual([3, 3, 3, 3]);
  await view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('an open search refreshes its existing words on BOARD and floor, and stops on close', async () => {
  const w = world();
  const view = await mount(
    <SearchPalette client={w.client} onOpen={() => {}} onClose={() => {}} />,
  );
  await view.type('input', 'original');
  await settle(200);
  expect(view.text()).toContain('Original task');
  w.state.changed = true;
  await w.signal();
  expect(view.text()).toContain('Changed task');
  expect((view.find('input') as HTMLInputElement).value).toBe('original');
  expect(w.state.searches).toEqual(['original', 'original']);
  await settle(30_000);
  expect(w.state.searches).toEqual(['original', 'original', 'original']);
  await view.type('input', 'pending');
  await w.signal();
  await settle(200);
  expect(w.state.searches.at(-1)).toBe('pending');
  expect(view.text()).not.toContain('Original task');
  await view.unmount();
  const count = w.state.searches.length;
  await settle(60_000);
  expect(w.state.searches).toHaveLength(count);
  expect(vi.getTimerCount()).toBe(0);
});

it('a board refresh preserves an in-flight Restore and its lost-answer retry id', async () => {
  const row = {
    batchId: 'batch',
    taskId: 'task',
    key: 'T-2',
    title: 'Deleted task',
    deletedAt: '2026-11-14T03:00:00Z',
    deletedBy: 'Synthetic person',
  };
  const operations: string[] = [];
  let lose: (() => void) | undefined;
  const w = world((path, init) => {
    if (path.endsWith('/task/bin'))
      return Promise.resolve(Response.json({ ok: true, bin: [row], more: false }));
    if (!path.endsWith('/task/restore')) return;
    operations.push((JSON.parse(String(init?.body)) as { operationId: string }).operationId);
    if (operations.length === 1)
      return new Promise<Response>((_, reject) => {
        lose = () => {
          reject(new TypeError('lost answer'));
        };
      });
    return Promise.resolve(Response.json({ ok: true, recordId: null, revision: null, detail: {} }));
  });
  const view = await mount(<DeletedTasks client={w.client} grantKey="reader" />);
  await settle();
  await view.click('[data-act="restore"] button');
  await w.signal();
  expect((view.find('[data-act="restore"] button') as HTMLButtonElement).disabled).toBe(true);
  await act(() => {
    lose?.();
  });
  await settle();
  expect(view.find('[data-restore-refused]')).not.toBeNull();
  await w.signal();
  expect(view.find('[data-restore-refused]')).not.toBeNull();
  await view.click('[data-act="restore"] button');
  await settle();
  expect(operations).toHaveLength(2);
  expect(operations[0]).toBeTypeOf('string');
  expect(operations[1]).toBe(operations[0]);
});

it('a board refresh retains the Work log search and rereads all loaded days', async () => {
  const asked: { before: string | null; query?: string }[] = [];
  const w = world((path, init) => {
    if (!path.endsWith('/task/ledger')) return;
    const body = JSON.parse(String(init?.body)) as { before: string | null; query?: string };
    asked.push(body);
    return Promise.resolve(Response.json(body.before === null ? FIRST : SECOND));
  });
  const view = await mount(<WorkLog client={w.client} grantKey="reader" navigate={() => {}} />);
  await settle();
  await view.type('input', 'gate');
  await settle();
  await view.click('.act__more');
  await settle();
  const before = asked.length;
  await w.signal();
  expect(asked.slice(before).map((body) => body.before)).toEqual([null, '2026-09-22']);
  expect(asked.slice(before).map((body) => body.query)).toEqual(['gate', 'gate']);
  expect((view.find('input') as HTMLInputElement).value).toBe('gate');
  expect(drawn(view)).toEqual(['e1', 'e2', 'e3']);
});

function Projection(props: { client: OperationsClient; grantKey: string; floor: RollupFloor }) {
  const read = useBoardProjectionRead<MapListResult>(props.client, {
    grantKey: props.grantKey,
    deps: [props.client],
    rollup: props.floor,
    run: () => props.client.read<MapListResult>('map.list', {}),
  });
  return <output>{read.state.outcome}</output>;
}

it('a supplied floor is retained and its queued read is retired when the owner changes', async () => {
  const w = world();
  const follows = new Set<() => void>();
  const floor: RollupFloor = {
    follow: (run) => {
      follows.add(run);
      return () => {
        follows.delete(run);
      };
    },
  };
  function Owner() {
    const [grantKey, setGrantKey] = useState('first');
    return (
      <>
        <button
          onClick={() => {
            for (const run of follows) run();
            flushSync(() => {
              setGrantKey('second');
            });
          }}
        >
          Switch owner
        </button>
        <Projection client={w.client} grantKey={grantKey} floor={floor} />
      </>
    );
  }
  const view = await mount(<Owner />);
  await settle();
  expect(follows.size).toBe(1);
  await view.click('button');
  await settle();
  expect(w.state.reads.filter((path) => path.endsWith('/map/list'))).toHaveLength(2);
  await act(() => {
    for (const run of follows) run();
  });
  await settle();
  expect(w.state.reads.filter((path) => path.endsWith('/map/list'))).toHaveLength(3);
  await view.unmount();
  expect(follows.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('a retained projection floor reads once when the shared BOARD transport is unavailable', async () => {
  world();
  let reads = 0;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'synthetic',
    signedIn: true,
    fetch: (input) => {
      if (String(input).includes('/live?'))
        return Promise.resolve(new Response(null, { status: 503 }));
      reads += 1;
      return Promise.resolve(Response.json({ ok: true, maps: [] }));
    },
  });
  const view = await mount(
    <MapsScreen client={client} grantKey="reader" rollup={tabRollupFloor()} />,
  );
  await settle();
  expect(reads).toBe(1);
  await settle(30_000);
  expect(reads).toBe(2);
  await view.unmount();
  expect(vi.getTimerCount()).toBe(0);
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
      run: async () => ({ ok: true as const, value: ++reads }),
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
