// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import * as live from '../../apps/web/src/data/live.ts';
import { useKeptStore, useHistoryList, type KeptStore } from '../../apps/web/src/assistant/kept.ts';
import { useCorrections, type Corrections } from '../../apps/web/src/assistant/use-corrections.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from './mount.tsx';

const ID = '11111111-1111-4111-8111-111111111111';
function signals() {
  const callbacks = new Map<string, Set<() => void>>();
  const retired: (() => void)[] = [];
  vi.spyOn(live, 'hubOf').mockReturnValue({
    downSince: null,
    watch: () => () => {},
    presence: () => () => {},
    follow: (topic, run) => {
      const callback = () => run('changed');
      const each = callbacks.get(topic) ?? new Set();
      callbacks.set(topic, each);
      each.add(callback);
      return () => {
        each.delete(callback);
        retired.push(callback);
      };
    },
  });
  return {
    retired,
    send: async (topic: string) => {
      await act(() => {
        for (const run of callbacks.get(topic) ?? []) run();
      });
      await settle();
    },
  };
}
const json = (value: unknown) => Response.json(value);
const refused = () => json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] });
function client(answer: (path: string) => Response | Promise<Response>) {
  return new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url) => Promise.resolve(answer(String(url))),
  });
}
const transcript = (body: string) => ({
  ok: true,
  conversation: { id: ID, title: 'Saved', scope: null },
  messages: [{ id: 'm1', role: 'agent', body }],
  wrapUp: null,
});
afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('queues a transcript invalidation during a reply and refreshes after it without replacing the held draft', async () => {
  const frames = signals();
  let reads = 0;
  let store: KeptStore | undefined;
  const api = client((path) =>
    path.endsWith('/conversation/read')
      ? ((reads += 1), json(transcript(`Stored ${reads}`)))
      : new Response(null, { status: 503 }),
  );
  sessionStorage.setItem(
    'ops-astro:drawer-tabs:alpha:one',
    JSON.stringify({ selected: ID, tabs: [ID] }),
  );
  function Host() {
    store = useKeptStore(api, 'alpha:one');
    return null;
  }
  const view = await mount(<Host />);
  await settle();
  await act(() => {
    store!.update((state) => ({
      ...state,
      draft: 'Held draft',
      answering: { [state.selected]: 1 },
    }));
  });
  await frames.send(`agent-conversation:${ID}`);
  expect(reads).toBe(1);
  await act(() => {
    store!.update((state) => ({ ...state, answering: {} }));
  });
  await settle();
  expect(reads).toBe(2);
  expect(store!.state.draft).toBe('Held draft');
  expect(store!.state.chats[0]!.messages[0]!.body).toBe('Stored 2');
  await view.unmount();
});

it('a retired conversation callback cannot trigger a read for the replacement owner', async () => {
  const frames = signals();
  let reads = 0;
  const api = client((path) =>
    path.endsWith('/conversation/read')
      ? ((reads += 1), json(transcript('Saved')))
      : new Response(null, { status: 503 }),
  );
  sessionStorage.setItem(
    'ops-astro:drawer-tabs:alpha:one',
    JSON.stringify({ selected: ID, tabs: [ID] }),
  );
  function Host({ owner }: { owner: string }) {
    useKeptStore(api, owner);
    return null;
  }
  const view = await mount(<Host owner="alpha:one" />);
  await settle();
  await view.render(<Host owner="alpha:two" />);
  const before = reads;
  await act(() => {
    for (const run of frames.retired) run();
  });
  await settle();
  expect(reads).toBe(before);
  await view.unmount();
});

it('a history reopen sent by the former client never lands in the replacement owner store', async () => {
  signals();
  let history: ReturnType<typeof useHistoryList> | undefined;
  let store: KeptStore | undefined;
  let release: ((value: Response) => void) | undefined;
  const old = client(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  const next = client(() => json(transcript('New owner')));
  function Host({ api }: { api: OperationsClient }) {
    store = useKeptStore(api);
    history = useHistoryList(api, store);
    return null;
  }
  const view = await mount(<Host api={old} />);
  await act(() => {
    history!.onOpen(ID);
  });
  await view.render(<Host api={next} />);
  await act(() => {
    release?.(json(transcript('Former owner private text')));
  });
  await settle();
  expect(store!.state.chats.some((chat) => chat.conversationId === ID)).toBe(false);
  await view.unmount();
});

const item = {
  correctionId: ID,
  pageUrl: 'https://example.test/',
  word: 'old',
  replacement: 'new',
  state: 'requested',
  approver: null,
  versionId: 'v1',
};
it('a corrections frame refreshes detail and already open receipts as well as the list', async () => {
  const frames = signals();
  const calls: string[] = [];
  let held: Corrections | undefined;
  let version = 'v1';
  const api = client((path) => {
    calls.push(path);
    if (path.endsWith('/live_correction/list')) return json({ ok: true, corrections: [item] });
    if (path.endsWith('/live_correction/read'))
      return json({ ok: true, correction: { ...item, versionId: version, verifiedForMs: 60000 } });
    return json({ ok: true, receipts: [] });
  });
  function Host() {
    held = useCorrections(api, undefined, 'owner');
    return null;
  }
  const view = await mount(<Host />);
  await settle();
  await act(() => {
    held!.openReceipts(ID);
  });
  await settle();
  const before = calls.length;
  version = 'v2';
  await frames.send('corrections');
  expect(calls.slice(before).some((path) => path.endsWith('/live_correction/read'))).toBe(true);
  expect(calls.slice(before).some((path) => path.endsWith('/live_correction/receipts'))).toBe(true);
  expect(held!.list[0]!.versionId).toBe('v2');
  await view.unmount();
});

it('a refused live list removes old correction controls and ignores an older pending detail', async () => {
  const frames = signals();
  let held: Corrections | undefined;
  let deny = false;
  let release: ((value: Response) => void) | undefined;
  const api = client((path) => {
    if (path.endsWith('/live_correction/list'))
      return deny ? refused() : json({ ok: true, corrections: [item] });
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  });
  function Host() {
    held = useCorrections(api, undefined, 'owner');
    return null;
  }
  const view = await mount(<Host />);
  await settle();
  await act(() => {
    held!.reread(ID);
  });
  deny = true;
  await frames.send('corrections');
  expect(held!.list).toEqual([]);
  await act(() => {
    release?.(json({ ok: true, correction: { ...item, state: 'approved', verifiedForMs: 60000 } }));
  });
  await settle();
  expect(held!.list).toEqual([]);
  await view.unmount();
});

it('a transcript read that meets a newly started reply waits for that reply before trying again', async () => {
  const frames = signals();
  let store: KeptStore | undefined;
  let reads = 0;
  let release: ((value: Response) => void) | undefined;
  const api = client(() => {
    reads += 1;
    return reads === 2
      ? new Promise<Response>((resolve) => {
          release = resolve;
        })
      : json(transcript(`Stored ${reads}`));
  });
  sessionStorage.setItem(
    'ops-astro:drawer-tabs:alpha:one',
    JSON.stringify({ selected: ID, tabs: [ID] }),
  );
  function Host() {
    store = useKeptStore(api, 'alpha:one');
    return null;
  }
  const view = await mount(<Host />);
  await settle();
  await frames.send(`agent-conversation:${ID}`);
  await act(() => {
    store!.update((state) => ({
      ...state,
      draft: 'Keep typing',
      answering: { [state.selected]: 1 },
    }));
  });
  await act(() => {
    release?.(json(transcript('Read before the reply')));
  });
  await settle();
  expect(store!.state.chats[0]!.messages[0]!.body).toBe('Stored 1');
  await act(() => {
    store!.update((state) => ({ ...state, answering: {} }));
  });
  await settle();
  expect(reads).toBe(3);
  expect(store!.state.draft).toBe('Keep typing');
  expect(store!.state.chats[0]!.messages[0]!.body).toBe('Stored 3');
  await view.unmount();
});
