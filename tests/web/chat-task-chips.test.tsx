// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from 'vitest';
import { ChatMessages, type TeamMessage } from '../../packages/ui/src/index.ts';
import { useChatTasks } from '../../apps/web/src/screens/team/chat-tasks.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
import { task } from './task-page-stub.tsx';

function chips() {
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
  messages,
}: {
  readonly client: OperationsClient;
  readonly messages: readonly TeamMessage[];
}) {
  const tasks = useChatTasks(client, 'alpha:me', messages);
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
