// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable require-await, max-lines-per-function -- act flushes asynchronous work; each case follows an owner change */

import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import {
  useVoiceSaves,
  type VoiceSaves,
} from '../../apps/web/src/screens/brand-voice/use-voice-saves.ts';
import { draftStore } from '../../apps/web/src/screens/brand-voice/drafts.ts';
import {
  registerPendingWrites,
  takePendingWrites,
} from '../../apps/web/src/session/pending-writes.ts';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { endThenSignOut } from '../../apps/web/src/sign-out.ts';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';
import { mount } from '../surfaces/mount.tsx';

const value = (main: string) => ({ main, followup: '', note: '' });
const json = () => new Response(JSON.stringify({ ok: true }));
afterEach(() => sessionStorage.clear());

it('a same-owner step-up keeps no-storage drafts and moves pending saves to its new client', async () => {
  const sessions = new SessionStore(null);
  sessions.set({
    portal: null,
    businessKey: 'alpha',
    email: 'first@example.test',
    sessionId: 'old',
  });
  const sent: { session: string | null; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    sent.push({
      session: new Headers(init?.headers).get(SESSION_HEADER),
      body: JSON.parse(String(init?.body ?? '{}')),
    });
    return json();
  };
  const client = (sessionId: string) =>
    new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, sessionId, fetch });
  const old = client('old');
  const next = client('next');
  let saves: VoiceSaves;
  function Probe(props: { readonly client: OperationsClient }) {
    saves = useVoiceSaves({
      client: props.client,
      clientId: 'client-a',
      version: 'v5',
      storage: null,
      enabled: true,
    });
    return null;
  }
  const page = await mount(<Probe client={old} />);
  await act(async () => {
    saves.edit('name', value('Kept without storage'));
  });
  sessions.set({
    portal: null,
    businessKey: 'alpha',
    email: 'first@example.test',
    sessionId: 'next',
  });
  await page.render(<Probe client={next} />);
  expect(saves!.drafts['name']).toEqual(value('Kept without storage'));
  expect(takePendingWrites(old)).toEqual([]);
  const pending = takePendingWrites(next);
  expect(pending).toHaveLength(1);
  sessions.clear();
  await page.unmount();
  await act(async () => {
    await endThenSignOut(
      () => next.mutate('session.end', {}),
      { apiOrigin: '', fetch },
      { businessKey: 'alpha', sessionId: 'next' },
      pending,
    );
  });
  expect(sent[0]).toMatchObject({
    session: 'next',
    body: { value: value('Kept without storage') },
  });
  expect(sent.every((call) => call.session === 'next')).toBe(true);
});

it.each(['success', 'failure'] as const)(
  'an old save %s after a new login cannot touch the new draft or message',
  async (outcome) => {
    const sessions = new SessionStore(sessionStorage);
    sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
    let finish!: () => void;
    let oldSaves: VoiceSaves;
    let newSaves: VoiceSaves;
    const fetch: typeof globalThis.fetch = async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      if (outcome === 'failure') throw new Error('Lost answer');
      return json();
    };
    const old = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
    const next = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch: async () => json(),
    });
    function Probe(props: { readonly client: OperationsClient }) {
      const saves = useVoiceSaves({
        client: props.client,
        clientId: 'client-a',
        version: 'v5',
        storage: sessionStorage,
        enabled: true,
      });
      if (props.client === old) oldSaves = saves;
      else newSaves = saves;
      return <div>{[...saves.failed.values()].join(' ')}</div>;
    }
    const page = await mount(<Probe client={old} />);
    await act(async () => {
      oldSaves.edit('name', value('Old'));
    });
    const pending = takePendingWrites(old);
    sessions.clear();
    const draining = pending[0]!(new AbortController().signal);
    await act(async () => {
      await Promise.resolve();
    });
    sessions.set({ portal: null, businessKey: 'alpha', email: 'second@example.test' });
    await page.render(<Probe key="new-owner" client={next} />);
    await act(async () => {
      newSaves.edit('name', value('New'));
    });
    await act(async () => {
      finish();
      await draining;
    });
    expect(draftStore(sessionStorage, 'alpha').of('client-a')).toEqual({ name: value('New') });
    expect(newSaves!.drafts['name']).toEqual(value('New'));
    expect(page.text()).toBe('');
    await page.unmount();
  },
);

it('registry cleanup cannot remove a replacement registration and take consumes it once', () => {
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async () => json(),
  });
  const old = registerPendingWrites(client, () => async () => {});
  expect(takePendingWrites(client)).toHaveLength(1);
  const clean = registerPendingWrites(client, () => async () => {});
  old();
  expect(takePendingWrites(client)).toHaveLength(1);
  expect(takePendingWrites(client)).toEqual([]);
  clean();
});
