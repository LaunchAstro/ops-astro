// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable require-await, max-lines-per-function -- act flushes asynchronous hook work; cases read as sequences */

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { draftStore } from '../../apps/web/src/screens/brand-voice/drafts.ts';
import {
  useVoiceSaves,
  type VoiceSaves,
} from '../../apps/web/src/screens/brand-voice/use-voice-saves.ts';
import { takePendingWrites } from '../../apps/web/src/session/pending-writes.ts';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { mount } from '../surfaces/mount.tsx';

const value = (main: string) => ({ main, followup: '', note: '' });
async function open(enabled = true) {
  const sessions = new SessionStore(sessionStorage);
  sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
  const store = draftStore(sessionStorage, 'alpha');
  store.put('client-a', 'name', value('Held answer'));
  const sent: unknown[] = [];
  let finish!: () => void;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    sessionId: 'old-session',
    fetch: async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)));
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return Response.json({ ok: true });
    },
  });
  let saves!: VoiceSaves;
  function Probe({ writable }: { readonly writable: boolean }) {
    saves = useVoiceSaves({
      client,
      clientId: 'client-a',
      version: 'v5',
      storage: sessionStorage,
      enabled: writable,
    });
    return <div />;
  }
  const page = await mount(<Probe writable={enabled} />);
  return {
    page,
    sessions,
    client,
    sent,
    saves: () => saves,
    finish: () => finish(),
    disable: async () => await page.render(<Probe writable={false} />),
  };
}

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

it('a restored draft with no timer gets one captured attempt and is not captured twice', async () => {
  const on = await open();
  const writes = takePendingWrites(on.client);
  expect(writes).toHaveLength(1);
  expect(takePendingWrites(on.client)).toEqual([]);
  on.sessions.clear();
  const running = Promise.all(
    writes.map(async (write) => await write(new AbortController().signal)),
  );
  await act(async () => {});
  expect(on.sent).toHaveLength(1);
  expect(on.sent[0]).toMatchObject({ value: value('Held answer') });
  on.finish();
  await running;
  await on.page.unmount();
});

it('a draft already saving when captured is waited for without sending it again', async () => {
  const on = await open();
  await act(async () => on.saves().retry('name'));
  expect(on.sent).toHaveLength(1);
  const writes = takePendingWrites(on.client);
  on.sessions.clear();
  const running = Promise.all(
    writes.map(async (write) => await write(new AbortController().signal)),
  );
  on.finish();
  await running;
  expect(on.sent).toHaveLength(1);
  await on.page.unmount();
});

it('capture sends only the mounted client draft when storage also holds other clients and businesses', async () => {
  const on = await open();
  draftStore(sessionStorage, 'alpha').put('client-b', 'name', value('Other client answer'));
  draftStore(sessionStorage, 'bravo').put('client-a', 'name', value('Other business answer'));
  const writes = takePendingWrites(on.client);
  on.sessions.clear();
  const running = Promise.all(
    writes.map(async (write) => await write(new AbortController().signal)),
  );
  await act(async () => {});
  expect(on.sent).toHaveLength(1);
  expect(on.sent[0]).toMatchObject({ clientId: 'client-a', value: value('Held answer') });
  on.finish();
  await running;
  await on.page.unmount();
});

it.each(['preview', 'became read-only', 'revoked'] as const)(
  'a held draft sends nothing when the questionnaire is %s',
  async (kind) => {
    const on = await open(kind !== 'preview');
    if (kind === 'became read-only') await on.disable();
    if (kind === 'revoked') on.sessions.clear();
    const writes = takePendingWrites(on.client);
    await Promise.all(writes.map(async (write) => await write(new AbortController().signal)));
    expect(on.sent).toEqual([]);
    await on.page.unmount();
  },
);

it('an already-aborted sign-out drain sends no restored draft', async () => {
  const on = await open();
  const writes = takePendingWrites(on.client);
  const controller = new AbortController();
  controller.abort();
  on.sessions.clear();
  await Promise.all(writes.map(async (write) => await write(controller.signal)));
  expect(on.sent).toEqual([]);
  await on.page.unmount();
});
