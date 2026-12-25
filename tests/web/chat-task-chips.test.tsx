// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatMessages, type TeamMessage } from '../../packages/ui/src/index.ts';
import { useChatTasks } from '../../apps/web/src/screens/team/chat-tasks.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
import { task } from './task-page-stub.tsx';

function chips(delay?: Promise<Response>) {
  const reads: unknown[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (_input, init) => {
      const body: unknown = JSON.parse(String(init?.body));
      const key =
        typeof body === 'object' && body !== null && 'recordId' in body ? body.recordId : null;
      reads.push(key);
      if (key === 'T-50' && delay) return delay;
      if (key === 'T-503') return Promise.resolve(new Response(null, { status: 503 }));
      return Promise.resolve(
        new Response(
          JSON.stringify(
            key === 'T-404'
              ? { refused: true, code: 'NOT_FOUND', names: [], fixes: [] }
              : { ok: true, task: task({ key: String(key), title: 'Prepare proofs' }) },
          ),
          { status: key === 'T-404' ? 404 : 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    },
  });
  return { reads, client };
}
const said: TeamMessage = {
  id: 'message',
  authorId: 'p-me',
  author: 'Ana',
  at: '2026-12-10T09:00:00Z',
  body: '#T-48 then #T-48 and #T-404, with #T-48suffix plain.',
};
function Probe({
  client,
  grantKey = 'alpha:me',
  messages,
}: {
  readonly client: OperationsClient;
  readonly grantKey?: string;
  readonly messages: readonly TeamMessage[];
}) {
  const tasks = useChatTasks(client, grantKey, messages);
  return (
    <ChatMessages
      conversationId="conversation"
      name="shoot-crew"
      messages={messages}
      lastRead={null}
      me="p-me"
      people={[]}
      tasks={tasks}
      target={null}
      onOpenTask={() => {}}
      onCopy={() => {}}
    />
  );
}

it('task keys are read once per tab and a refused key stays plain text', async () => {
  const { client, reads } = chips();
  const view = <Probe client={client} messages={[said]} />;
  const m = await mount(view);
  await vi.waitFor(() => expect(m.all('.tchip')).toHaveLength(2));
  expect(reads.toSorted()).toEqual(['T-404', 'T-48']);
  expect(m.text()).toContain('#T-404');
  expect(m.text()).toContain('#T-48suffix');
  await m.render(<Probe client={client} messages={[said, { ...said, id: 'second' }]} />);
  await vi.waitFor(() => expect(m.all('.tchip')).toHaveLength(4));
  await m.unmount();
  const again = await mount(view);
  await vi.waitFor(() => expect(again.all('.tchip')).toHaveLength(2));
  expect(reads).toHaveLength(2);
});

it('keeps resolved chips during another read, caches refusals and asks again after an outage', async () => {
  let finish: ((response: Response) => void) | undefined;
  const delay = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const { client, reads } = chips(delay);
  const first = { ...said, body: '#T-48 #T-503 #T-404' };
  const m = await mount(<Probe client={client} messages={[first]} />);
  await vi.waitFor(() => expect(m.all('.tchip')).toHaveLength(1));
  await m.render(
    <Probe client={client} messages={[first, { ...said, id: 'later', body: '#T-50' }]} />,
  );
  expect(m.all('.tchip')).toHaveLength(1);
  expect(m.text()).toContain('#T-503');
  expect(m.text()).toContain('#T-404');
  await act(() =>
    finish?.(Response.json({ ok: true, task: task({ key: 'T-50', title: 'Later' }) })),
  );
  await vi.waitFor(() => expect(m.all('.tchip')).toHaveLength(2));
  await m.render(<Probe client={client} messages={[first]} />);
  // Found and refused keys are read once; the one with no answer, at each look.
  expect(reads.filter((key) => key !== 'T-503').toSorted()).toEqual(['T-404', 'T-48', 'T-50']);
  expect(reads.filter((key) => key === 'T-503')).toHaveLength(3);
});

const pass = async (ms: number) => await act(() => vi.advanceTimersByTimeAsync(ms));

const named = [{ ...said, body: '#T-48' }];
const refused = { refused: true, code: 'NOT_FOUND', names: [], fixes: [] } as const;

describe('a failed task read', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('draws the name by itself once the server is back', async () => {
    const { client } = chips();
    const read = vi.spyOn(client, 'read').mockRejectedValueOnce(new Error('offline'));
    const m = await mount(<Probe client={client} messages={named} />);
    await pass(0);
    expect(m.all('.tchip')).toHaveLength(0);
    await pass(5_000);
    expect(m.all('.tchip')).toHaveLength(1);
    await pass(10 * 60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('tries an outage again at a slowing pace, and not once Chat is closed', async () => {
    const { client } = chips();
    const read = vi.spyOn(client, 'read').mockRejectedValue(new Error('offline'));
    const m = await mount(<Probe client={client} messages={named} />);
    await pass(5 * 60_000);
    expect(read.mock.calls.length).toBeGreaterThan(4);
    expect(read.mock.calls.length).toBeLessThan(10);
    const asked = read.mock.calls.length;
    await m.unmount();
    await pass(5 * 60_000);
    expect(read).toHaveBeenCalledTimes(asked);
  });
});

describe('an answered task read', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('never asks again by itself for a task the person may not see', async () => {
    const { client } = chips();
    const read = vi.spyOn(client, 'read').mockResolvedValue(refused);
    const m = await mount(<Probe client={client} messages={named} />);
    await pass(10 * 60_000);
    expect(m.all('.tchip')).toHaveLength(0);
    expect(m.text()).toContain('#T-48');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads an old answer again at the next look, and drops a name no longer theirs', async () => {
    const { client } = chips();
    const m = await mount(<Probe client={client} messages={named} />);
    await pass(0);
    expect(m.all('.tchip')).toHaveLength(1);
    await pass(6 * 60_000);
    vi.spyOn(client, 'read').mockResolvedValue(refused);
    await m.render(
      <Probe client={client} messages={[...named, { ...said, id: 'more', body: '#T-49' }]} />,
    );
    await pass(0);
    expect(m.all('.tchip')).toHaveLength(0);
  });
});

it('isolates resolved chips by client and grant even when the message key is unchanged', async () => {
  const first = chips();
  const m = await mount(<Probe client={first.client} messages={named} />);
  await vi.waitFor(() => expect(m.all('.tchip')).toHaveLength(1));
  const denied = { refused: true, code: 'NOT_FOUND', names: [], fixes: [] } as const;
  const grant = vi.spyOn(first.client, 'read').mockResolvedValue(denied);
  await m.render(<Probe client={first.client} grantKey="alpha:other" messages={named} />);
  expect(m.all('.tchip')).toHaveLength(0);
  expect(grant).toHaveBeenCalledTimes(1);
  await m.render(<Probe client={first.client} messages={named} />);
  expect(m.all('.tchip')).toHaveLength(1);
  const next = chips();
  vi.spyOn(next.client, 'read').mockResolvedValue(denied);
  await m.render(<Probe client={next.client} messages={named} />);
  expect(m.all('.tchip')).toHaveLength(0);
  expect(m.text()).toContain('#T-48');
});
