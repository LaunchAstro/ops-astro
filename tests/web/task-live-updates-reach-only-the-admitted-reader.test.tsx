// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Spec #3649, ticket #3650: who a task screen asks live updates for, at the
// mounted-screen seam. External task readers, client faces and signed-out or
// inactive timers ask for nothing beyond what they already follow; an admitted
// agency reader follows its own updates. Business, client and person
// admission is the token route's (`task-live-topics-stay-with-their-reader`).
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { timerFrame, TaskTimerStrip } from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { tick, TASK_ID } from './task-page-stub.tsx';
import { dependentServer, KEY } from './dependent-reads-support.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- unmount in order.
    await view.unmount();
  }
});
async function show(element: Parameters<typeof mount>[0]): Promise<Mounted> {
  const view = await mount(element);
  mounted.push(view);
  return view;
}

/** Topics no reader outside the agency, and no unadmitted reader, may follow from a task screen. */
const AGENCY_ONLY = ['board', 'account', 'people', 'clients'];

type Server = ReturnType<typeof dependentServer>;
const page = (server: Server) => (
  <TaskDetailScreen client={server.client} grantKey="alpha:ada" taskKey={KEY} />
);
async function emit(server: Server, topic: string) {
  await act(() => {
    server.frame('invalidate', topic);
  });
  await tick();
}

function timerWorld(signedIn: boolean) {
  const sent: string[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn,
    fetch: (input) => {
      const path = String(input);
      sent.push(path);
      if (path.includes('/live?'))
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
              },
            }),
          ),
        );
      return Promise.resolve(Response.json({ ok: true, running: null }));
    },
  });
  return {
    client,
    sent,
    signal: async (topic: string) => {
      await act(() => {
        stream?.enqueue(new TextEncoder().encode(`event: invalidate\ndata: ${topic}\n\n`));
      });
      await settle();
    },
  };
}
const frame = (client: OperationsClient, active: boolean) =>
  timerFrame(
    { client, grantKey: 'alpha:ada' },
    active,
    null,
    <TaskTimerStrip onSelect={() => {}} />,
  );

it("an external task reader's page follows its own task only, and other parties' changes re-read nothing", async () => {
  const server = dependentServer();
  server.delegate();
  await show(page(server));
  await tick();
  const asked = server.streams().flat();
  expect(asked).toContain(`task:${TASK_ID}`);
  for (const topic of AGENCY_ONLY) expect(asked).not.toContain(topic);
  const before = server.requests('/task/read').length;
  for (const topic of AGENCY_ONLY) {
    // eslint-disable-next-line no-await-in-loop -- one frame at a time, in order.
    await emit(server, topic);
  }
  expect(server.requests('/task/read')).toHaveLength(before);
});

it('a client-face timer frame asks for no live updates and reads nothing', async () => {
  const w = timerWorld(true);
  await show(frame(w.client, false));
  await settle();
  expect(w.sent).toEqual([]);
});

it('a signed-out timer frame asks for no live updates and reads nothing', async () => {
  const w = timerWorld(false);
  await show(frame(w.client, false));
  await settle();
  expect(w.sent).toEqual([]);
});

it('positive: an active agency timer follows its own updates and re-reads the running timer on one', async () => {
  const w = timerWorld(true);
  await show(frame(w.client, true));
  await settle();
  expect(w.sent).toEqual(['/api/b/alpha/time/running', '/api/b/alpha/live?topic=account']);
  await w.signal('account');
  expect(w.sent.filter((path) => path.endsWith('/time/running'))).toHaveLength(2);
});

it("positive: an admitted agency task page re-reads on its reader's own update", async () => {
  const server = dependentServer();
  await show(page(server));
  await tick();
  expect(server.streams().flat()).toContain('account');
  const before = server.requests('/task/read').length;
  await emit(server, 'account');
  expect(server.requests('/task/read')).toHaveLength(before + 1);
});
