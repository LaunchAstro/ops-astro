// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { initial } from '../../apps/web/src/assistant/chats.ts';
import { usePicks } from '../../apps/web/src/assistant/picks.ts';
import { replyLine } from '../../apps/web/src/assistant/proposals.ts';
import { useStore } from '../../apps/web/src/assistant/store.ts';
import {
  TaskTimerProvider,
  TaskTimerButton,
  TaskTimerStrip,
  useTimerState,
} from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { mount, unmountAll } from './perspective-support.tsx';
import { task } from './task-page-stub.tsx';

const ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE = 'proposal-77777777-7777-4777-8777-777777777777';
const START = '2026-10-09T01:00:00Z';
const json = (body: unknown) => Response.json(body);
const found = (title: string, running = true) =>
  json({
    ok: true,
    task: task({
      id: ID,
      key: 'T-1',
      title,
      time: {
        entries: [],
        totalMinutes: 0,
        running: running ? { entryId: 'entry', startedAt: START } : null,
      },
    }),
  });
async function tick(ms = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function world(reply: (path: string, init?: RequestInit) => Promise<Response>) {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const reads: string[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'synthetic',
    signedIn: true,
    fetch: (input, init) => {
      const path = String(input);
      if (path.includes('/live?'))
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                stream = c;
              },
            }),
          ),
        );
      reads.push(path);
      return reply(path, init);
    },
  });
  return {
    client,
    reads,
    signal: async (topic: string) => {
      await act(() => {
        stream?.enqueue(new TextEncoder().encode(`event: invalidate\ndata: ${topic}\n\n`));
      });
      await tick();
    },
  };
}

function PickCard(props: {
  client: OperationsClient;
  grantKey?: string;
  onStore?: (store: ReturnType<typeof useStore>) => void;
}) {
  const store = useStore(() => {
    const state = initial();
    const line = replyLine('```task\n{"action":"edit","title":"Next"}\n```', false, {
      pick: true,
      tasks: [{ n: 1, taskId: ID, revision: 1 }],
    });
    return {
      ...state,
      chats: [
        {
          ...state.chats[0]!,
          messages: [{ id: MESSAGE, role: 'ai' as const, cites: [], ...line }],
        },
      ],
    };
  });
  props.onStore?.(store);
  const move = usePicks(props, store);
  const pick = store.state.chats[0]?.messages[0]?.proposal?.pick;
  return (
    <>
      <output>{JSON.stringify(pick)}</output>
      <button onClick={() => move('chat-1', MESSAGE, { choose: ID })}>Choose</button>
    </>
  );
}

it('mounted pick rows refresh without losing a chosen target, and newer answers win', async () => {
  let title = 'Original';
  let pending: ((response: Response) => void) | undefined;
  let hold = false;
  const w = world(() =>
    hold
      ? new Promise<Response>((resolve) => {
          pending = resolve;
        })
      : Promise.resolve(found(title)),
  );
  const view = await mount(<PickCard client={w.client} grantKey="reader" />);
  await tick();
  expect(view.text()).toContain('Original');
  await view.click('button');
  hold = true;
  await w.signal('board');
  expect(pending).toBeTypeOf('function');
  hold = false;
  title = 'Newest';
  await w.signal('board');
  expect(view.text()).toContain('Newest');
  expect(view.text()).toContain(`"chosen":"${ID}"`);
  await act(() => {
    pending?.(found('Obsolete'));
  });
  await tick();
  expect(view.text()).not.toContain('Obsolete');
  title = 'Floor result';
  await tick(30_000);
  expect(view.text()).toContain('Floor result');
});

function TimerReadout() {
  const { state } = useTimerState();
  return <output>{JSON.stringify(state)}</output>;
}
function Timer(props: { client: OperationsClient; grantKey?: string }) {
  return (
    <TaskTimerProvider client={props.client} grantKey={props.grantKey ?? 'reader'}>
      <TaskTimerButton task={{ id: ID, key: 'T-1', title: 'Original' }} busy={false} />
      <TaskTimerStrip onSelect={() => {}} />
      <TimerReadout />
    </TaskTimerProvider>
  );
}

it('mounted timer discovers a remote start on account changes and follows its stop on the floor', async () => {
  let running = true;
  const w = world((path) =>
    Promise.resolve(
      path.endsWith('/time/running')
        ? json({
            ok: true,
            running: running ? { taskId: ID, entryId: 'entry', startedAt: START } : null,
          })
        : found('Remote timer', running),
    ),
  );
  const view = await mount(<Timer client={w.client} />);
  await tick();
  await w.signal('account');
  expect(view.find('[data-task-timer-strip]')?.textContent).toContain('Remote timer');
  running = false;
  await tick(30_000);
  expect(view.find('[data-task-timer-strip]')?.textContent).toBe('Start timer');
});

it('a timer refresh cannot settle a pending Start or replace its newer result', async () => {
  let start: ((response: Response) => void) | undefined;
  let refresh: ((response: Response) => void) | undefined;
  const w = world(
    (path) =>
      new Promise<Response>((resolve) => {
        if (path.endsWith('/time/start')) start = resolve;
        else if (path.endsWith('/task/read')) refresh = resolve;
        else resolve(json({ ok: true, running: null }));
      }),
  );
  const view = await mount(<Timer client={w.client} />);
  await view.click('[data-timer]');
  await w.signal('account');
  expect(refresh).toBeTypeOf('function');
  expect(view.text()).toContain('Saving timer');
  await act(() => {
    start?.(
      json({ recordId: null, revision: null, detail: { entryId: 'entry', startedAt: START } }),
    );
  });
  await tick();
  expect(view.text()).not.toContain('Saving timer');
  await act(() => {
    refresh?.(found('Stale timer', false));
  });
  await tick();
  expect(view.find('[data-task-timer-strip]')?.textContent).toContain('Original');
  expect(view.text()).not.toContain('Stale timer');
});

it('pick replies from a prior owner or an unmounted card cannot replace current rows', async () => {
  let pending: ((response: Response) => void) | undefined;
  let hold = false;
  const w = world(() =>
    hold
      ? new Promise<Response>((resolve) => {
          pending = resolve;
        })
      : Promise.resolve(found('Current')),
  );
  let store: ReturnType<typeof useStore> | undefined;
  const show = (grantKey: string) => (
    <PickCard
      client={w.client}
      grantKey={grantKey}
      onStore={(current) => {
        store = current;
      }}
    />
  );
  const view = await mount(show('first'));
  await tick();
  hold = true;
  await w.signal('board');
  const prior = pending;
  await view.render(show('second'));
  hold = false;
  await w.signal('board');
  await act(() => {
    prior?.(found('Prior owner'));
  });
  await tick();
  expect(view.text()).not.toContain('Prior owner');
  hold = true;
  await w.signal('board');
  const before = store?.now();
  await view.unmount();
  await act(() => {
    pending?.(found('After unmount'));
  });
  await tick();
  expect(store?.now()).toBe(before);
  expect(vi.getTimerCount()).toBe(0);
});
