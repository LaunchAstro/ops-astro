// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useChatOutbox } from '../../apps/web/src/screens/team/outbox.ts';
import { messageAddress, threadAddress } from '../../apps/web/src/screens/team/chat-links.ts';
import { mount } from '../surfaces/mount.tsx';
import type { StorageLike } from '../../apps/web/src/session/storage-slot.ts';
const kept = (): StorageLike => {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
};
function Form({
  client,
  storage,
  owner = 'alpha:me',
}: {
  client: OperationsClient;
  storage: StorageLike;
  owner?: string;
}) {
  const outbox = useChatOutbox(client, owner, storage, (name, body, options) =>
    client.mutate(name, body, options),
  );
  return (
    <>
      <button onClick={() => outbox.onSend('group', 'conversation', 'Held reply', [], 'root')}>
        Send
      </button>
      {outbox.unsent.map((entry) => (
        <button key={entry.id} data-retry onClick={() => outbox.onResend(entry.id)}>
          {entry.parentId}:{entry.state}
        </button>
      ))}
    </>
  );
}
it('a reply reload retains its parent and operation id, and another reader cannot inherit it', async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return await Promise.reject(new Error('Connection lost'));
    },
  });
  const storage = kept();
  const first = await mount(<Form client={client} storage={storage} />);
  await first.click('button');
  await expect.poll(() => first.text()).toContain('root:unanswered');
  await first.unmount();
  const again = await mount(<Form client={client} storage={storage} />);
  await again.click('[data-retry]');
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[1]?.['parentId']).toBe('root');
  await again.render(<Form client={client} storage={storage} owner="alpha:other" />);
  expect(again.find('[data-retry]')).toBeNull();
});
it('reply links carry the conversation, root and reply; closing keeps the conversation only', () => {
  const message = {
    id: 'reply',
    parentId: 'root',
    authorId: 'me',
    author: 'Me',
    body: 'Reply',
    at: '',
  };
  const link = messageAddress('https://example.test', 'conversation', message);
  expect(link).toBe('https://example.test/chat?conversation=conversation&thread=root#reply');
  expect(threadAddress(new URL(link), null)).toBe('/chat?conversation=conversation');
});
