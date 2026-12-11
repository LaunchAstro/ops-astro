// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
import { TaskSplit } from '../../apps/web/src/screens/task/TaskSplit.tsx';
import { useLayoutStore } from '../../apps/web/src/shell/layout-store.ts';
import type { Session } from '../../apps/web/src/session/token.ts';
import { json } from './perspective-support.tsx';

it('clamps stored widths, saves on release, restores on reload and drops another person’s layout', async () => {
  const { requests, ada, Layout } = layoutFixture();
  const view = await mount(<Layout session={ada} />);
  const value = () => Number(view.find('[role="separator"]')?.getAttribute('aria-valuenow'));
  const key = (name: string, shiftKey = false) =>
    act(() =>
      view
        .find('[role="separator"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: name, shiftKey })),
    );
  const initial = value();
  await key('ArrowLeft', true);
  expect(value()).toBe(initial + 64);
  expect(requests[0]).toMatchObject({ preference: 'task.chatWidth', value: initial + 64 });
  expect(requests[0]).not.toHaveProperty('person');
  await view.unmount();
  const reloaded = await mount(<Layout session={ada} />);
  expect(Number(reloaded.find('[role="separator"]')?.getAttribute('aria-valuenow'))).toBe(
    initial + 64,
  );
  await reloaded.render(<Layout session={{ ...ada, email: 'bo@example.test' }} />);
  expect(Number(reloaded.find('[role="separator"]')?.getAttribute('aria-valuenow'))).toBe(initial);
  const clamped = await mount(
    <TaskSplit
      store={{ layout: { 'task.chatWidth': 100000 }, save: vi.fn() }}
      task="Task"
      chat="Conversation"
      binned={false}
    />,
  );
  expect(Number(clamped.find('[role="separator"]')?.getAttribute('aria-valuenow'))).toBe(
    Math.floor(window.innerWidth * 0.6),
  );
});

function layoutFixture() {
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      stored.set(key, value);
    },
    removeItem: (key: string) => {
      stored.delete(key);
    },
  };
  const requests: Record<string, unknown>[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: ((url, init) => {
      if (String(url).endsWith('/preference/read')) return new Promise<Response>(() => {});
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Promise.resolve(json({ recordId: null, revision: null }));
    }) as typeof fetch,
  });
  const ada: Session = { businessKey: 'alpha', email: 'ada@example.test', portal: null };
  function Layout(props: { readonly session: Session }) {
    const store = useLayoutStore(client, props.session, storage);
    return <TaskSplit store={store} task="Task" chat="Conversation" binned={false} />;
  }
  return { requests, ada, Layout };
}
