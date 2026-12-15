// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, StrictMode } from 'react';
import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { timerFrame, TaskTimerStrip } from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { mount, settle } from '../surfaces/mount.tsx';

const json = (body: unknown): Response => new Response(JSON.stringify(body));
const found = (id: string): Response =>
  json({
    ok: true,
    running: {
      taskId: id,
      entryId: id,
      startedAt: '2026-12-10T01:00:00.000Z',
    },
  });
const client = (fetch: typeof globalThis.fetch): OperationsClient =>
  new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
const frame = (transport: OperationsClient, owner: string, active = true) =>
  timerFrame(
    { client: transport, grantKey: owner },
    active,
    null,
    <TaskTimerStrip onSelect={() => {}} />,
  );

it('StrictMode checks an empty timer once and a signed-out frame asks nothing', async () => {
  const sent: string[] = [];
  const transport = client((url) => {
    sent.push(String(url));
    return Promise.resolve(json({ ok: true, running: null }));
  });
  const view = await mount(<StrictMode>{frame(transport, 'owner', false)}</StrictMode>);
  expect(sent).toHaveLength(0);
  await view.render(<StrictMode>{frame(transport, 'owner')}</StrictMode>);
  await settle();
  expect(sent.filter((path) => path.endsWith('/time/running'))).toHaveLength(1);
  await view.render(<StrictMode>{frame(transport, 'owner')}</StrictMode>);
  expect(sent).toEqual(['/api/b/alpha/time/running', '/api/b/alpha/live?topic=account']);
});

it('StrictMode mounting an active frame makes one discovery request', async () => {
  const sent: string[] = [];
  const transport = client((url) => {
    sent.push(String(url));
    return Promise.resolve(json({ ok: true, running: null }));
  });
  await mount(<StrictMode>{frame(transport, 'owner')}</StrictMode>);
  expect(sent.filter((path) => path.endsWith('/time/running'))).toHaveLength(1);
});

it.each(['same-owner', 'new-owner'])(
  'a late timer answer cannot replace the %s transport binding',
  async (owner) => {
    let answer: ((response: Response) => void) | undefined;
    const first = client(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const next = client((url) =>
      Promise.resolve(
        String(url).endsWith('/time/running') ? found('current-entry') : json({ ok: true }),
      ),
    );
    const view = await mount(frame(first, 'same-owner'));
    await view.render(frame(next, owner));
    await settle();
    await act(() => {
      answer?.(found('stale-entry'));
    });
    const stopped: string[] = [];
    const stop = client((url, init) => {
      if (String(url).endsWith('/time/stop')) stopped.push(String(init?.body));
      return Promise.resolve(json({ recordId: null, revision: null, detail: {} }));
    });
    await view.render(frame(stop, owner));
    await view.click('.appbar__timer');
    expect(stopped).toHaveLength(1);
    expect(JSON.parse(stopped[0]!)).toMatchObject({
      taskId: 'current-entry',
      expectedEntryId: 'current-entry',
    });
  },
);
