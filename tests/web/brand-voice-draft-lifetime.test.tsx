// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable require-await, max-lines-per-function -- act flushes asynchronous hook work; cases read as sequences */

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { draftStore } from '../../apps/web/src/screens/brand-voice/drafts.ts';
import {
  useVoiceSaves,
  type VoiceSaves,
} from '../../apps/web/src/screens/brand-voice/use-voice-saves.ts';
import { SessionStore, voiceDraftKey } from '../../apps/web/src/session/token.ts';
import { mount } from '../surfaces/mount.tsx';

const value = (main: string) => ({ main, followup: '', note: '' });
const response = () => new Response(JSON.stringify({ ok: true }), { status: 200 });

async function editor(storage: Storage | null) {
  const sent: unknown[] = [];
  let fail = true;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)));
      if (fail) throw new Error('Offline');
      return response();
    },
  });
  let saves: VoiceSaves;
  function Probe() {
    saves = useVoiceSaves({ client, clientId: 'client-a', version: 'v5', storage, enabled: true });
    return <div>{[...saves.failed.values()].join(' ')}</div>;
  }
  const page = await mount(<Probe />);
  return {
    page,
    sent,
    saves: () => saves,
    succeed: () => {
      fail = false;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('questionnaire draft lifetime', () => {
  it.each(['absent', 'blocked', 'working'] as const)(
    'retry sends the newest held answer with %s tab storage',
    async (kind) => {
      const storage = kind === 'absent' ? null : sessionStorage;
      if (kind === 'blocked')
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new Error('Blocked');
        });
      const on = await editor(storage);
      await act(async () => {
        on.saves().edit('name', value('Older'));
        await on.saves().flush();
      });
      await act(async () => {
        on.saves().edit('name', value('Newest'));
        await on.saves().flush();
      });
      expect(on.page.text()).toContain(
        kind === 'working' ? 'remains in this browser' : 'remains on this page',
      );
      on.succeed();
      await act(async () => {
        on.saves().retry('name');
      });
      expect(on.sent).toHaveLength(3);
      expect(on.sent[2]).toMatchObject({ value: value('Newest') });
      expect(on.page.text()).toBe('');
      await on.page.unmount();
    },
  );

  it('an input event after the session ends cannot recreate a draft before React unmounts', async () => {
    const sessions = new SessionStore(sessionStorage);
    sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
    const on = await editor(sessionStorage);
    await act(async () => {
      on.saves().edit('name', value('Before'));
    });
    sessions.clear();
    await act(async () => {
      on.saves().edit('name', value('After'));
      on.saves().retry('name');
    });
    expect(sessionStorage.getItem(voiceDraftKey('alpha'))).toBeNull();
    expect(on.sent).toHaveLength(0);
    sessions.set({ portal: null, businessKey: 'alpha', email: 'second@example.test' });
    expect(draftStore(sessionStorage, 'alpha').of('client-a')).toEqual({});
    await on.page.unmount();
  });

  it('an ended store cannot read, replace or delete a later login draft', () => {
    const sessions = new SessionStore(sessionStorage);
    sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
    const old = draftStore(sessionStorage, 'alpha');
    old.put('client-a', 'name', value('Old'));
    sessions.clear();
    sessions.set({ portal: null, businessKey: 'alpha', email: 'second@example.test' });
    const next = draftStore(sessionStorage, 'alpha');
    next.put('client-a', 'name', value('New'));
    expect(old.of('client-a')).toEqual({});
    old.drop('client-a', 'name');
    old.put('client-a', 'other', value('Late'));
    expect(next.of('client-a')).toEqual({ name: value('New') });
  });

  it('a pending timer sends nothing after revocation clears the session', async () => {
    vi.useFakeTimers();
    const sessions = new SessionStore(sessionStorage);
    sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
    const on = await editor(sessionStorage);
    await act(async () => {
      on.saves().edit('name', value('Unsent'));
    });
    sessions.end({
      address: '/portal/client-a/brand-voice/',
      businessKey: 'alpha',
      code: 'AUTH_ACCESS_ENDED',
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(650);
    });
    expect(on.sent).toHaveLength(0);
    await on.page.unmount();
  });

  it('a quota failure after a stored answer retries the newest in-memory answer', async () => {
    const on = await editor(sessionStorage);
    await act(async () => {
      on.saves().edit('name', value('Stored'));
      await on.saves().flush();
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Quota');
    });
    await act(async () => {
      on.saves().edit('name', value('Newest'));
      await on.saves().flush();
    });
    expect(on.page.text()).toContain('remains on this page');
    on.succeed();
    await act(async () => {
      on.saves().retry('name');
    });
    expect(on.sent[2]).toMatchObject({ value: value('Newest') });
    expect(on.page.text()).toBe('');
    await on.page.unmount();
  });

  it.each(['replace person', 'failed removal'] as const)(
    'stored answers stay with their generation after %s',
    (kind) => {
      const sessions = new SessionStore(sessionStorage);
      sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
      draftStore(sessionStorage, 'alpha').put('client-a', 'name', value('Private draft'));
      if (kind === 'failed removal') {
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
          throw new Error('Blocked');
        });
        sessions.clear();
      }
      sessions.set({ portal: null, businessKey: 'alpha', email: 'second@example.test' });
      expect(draftStore(sessionStorage, 'alpha').of('client-a')).toEqual({});
    },
  );

  it('same-session reload keeps its own answers separated by business and client', () => {
    const sessions = new SessionStore(sessionStorage);
    sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
    draftStore(sessionStorage, 'alpha').put('client-a', 'name', value('Kept'));
    expect(new SessionStore(sessionStorage).session?.email).toBe('first@example.test');
    expect(draftStore(sessionStorage, 'alpha').of('client-a')).toEqual({ name: value('Kept') });
    expect(draftStore(sessionStorage, 'alpha').of('client-b')).toEqual({});
    expect(draftStore(sessionStorage, 'bravo').of('client-a')).toEqual({});
  });
});
