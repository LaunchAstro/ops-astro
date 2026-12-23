// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Ticket #3660 (owner decision Q77): an owner or admin sees who is timing
// what now, each counting up, and the list re-reads on the reader's own account topic. A
// staff member's read is refused: they see nothing and ask for no live topic.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TeamTiming } from '../../apps/web/src/screens/projects/team-timing.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';

const ROW = {
  person: { personId: '22222222-2222-4222-8222-222222222222', name: 'Noah Example' },
  task: { id: '11111111-1111-4111-8111-111111111111', key: 'T-1', title: 'Made-up task' },
  startedAt: '2026-12-22T10:00:00Z',
};
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- unmount in order.
    await view.unmount();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function world(answer: () => Response) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-22T10:00:05Z'));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const state = { reads: 0, live: [] as string[] };
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (input) => {
      const path = String(input);
      if (path.includes('/live?')) {
        state.live.push(path);
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
              },
            }),
          ),
        );
      }
      if (path.endsWith('/time/team')) state.reads += 1;
      return Promise.resolve(answer());
    },
  });
  return {
    client,
    state,
    signal: async (topic: string) => {
      await act(async () => {
        stream?.enqueue(new TextEncoder().encode(`event: invalidate\ndata: ${topic}\n\n`));
        await vi.advanceTimersByTimeAsync(1);
      });
    },
  };
}

async function show(client: OperationsClient): Promise<Mounted> {
  const view = await mount(<TeamTiming client={client} grantKey="alpha:owner" />);
  mounted.push(view);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  return view;
}

it("positive: an owner sees who is timing what, counting up, and the list re-reads on the reader's own account topic", async () => {
  const w = world(() => Response.json({ ok: true, running: [ROW] }));
  const view = await show(w.client);
  const row = view.find(`[data-team-timing-row="${ROW.person.personId}"]`);
  expect(row?.textContent).toContain('Noah Example');
  expect(row?.textContent).toContain('Made-up task');
  expect(view.find('[data-team-timing-clock]')?.textContent).toBe('0:00:05');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(view.find('[data-team-timing-clock]')?.textContent).toBe('0:00:07');
  expect(w.state.live.some((path) => path.includes('topic=account'))).toBe(true);
  const before = w.state.reads;
  await w.signal('account');
  expect(w.state.reads).toBe(before + 1);
});

it('a staff member is refused: nothing is drawn and no live topic is asked', async () => {
  const w = world(() =>
    Response.json(
      { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] },
      { status: 403 },
    ),
  );
  const view = await show(w.client);
  expect(view.find('[data-team-timing]')).toBeNull();
  expect(w.state.live).toEqual([]);
});
