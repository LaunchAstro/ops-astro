// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Each website edit keeps one intent through retry, a failed save prevents submit, and an
// older response or a departed page never clears or sends a newer person's draft.

import { act, type ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { SessionStore, voiceDraftKey } from '../../apps/web/src/session/token.ts';
import {
  useWebsiteSaves,
  type WebsiteSaves,
} from '../../apps/web/src/screens/website-onboarding/use-website-saves.ts';
import { mount } from '../surfaces/mount.tsx';

const answer = (main: string) => ({ main, followup: '', note: '' });
afterEach(() => sessionStorage.clear());
function world() {
  const sent: Record<string, unknown>[] = [];
  let fail = false;
  let hold: Promise<void> | null = null;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (hold !== null) await hold;
      if (fail) throw new TypeError('offline');
      return Response.json({ ok: true, detail: {} });
    },
  });
  let saves: WebsiteSaves;
  function Form(props: { readonly enabled: boolean }): ReactElement {
    saves = useWebsiteSaves({
      client,
      grantKey: 'alpha:reader-one',
      clientId: 'client-a',
      version: 'v1',
      storage: sessionStorage,
      enabled: props.enabled,
    });
    return <p>{JSON.stringify(saves.drafts)}</p>;
  }
  return {
    sent,
    Form,
    get saves() {
      return saves!;
    },
    fail: () => {
      fail = true;
    },
    recover: () => {
      fail = false;
    },
    hold: (gate: Promise<void>) => {
      hold = gate;
    },
  };
}

// oxlint-disable-next-line max-lines-per-function -- the group owns four separate queue lifecycle cases
describe('website answer saves', () => {
  it('a late failed save after sign-out never restores the erased website draft', async () => {
    const sessions = new SessionStore(sessionStorage);
    sessions.set({ email: 'client@example.test', businessKey: 'alpha', portal: null });
    const w = world();
    await mount(<w.Form enabled />);
    let release!: () => void;
    w.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    await act(() => {
      w.saves.edit('one', answer('Private draft'));
    });
    let running!: Promise<boolean>;
    await act(() => {
      running = w.saves.flush();
    });
    sessions.clear();
    expect(sessionStorage.getItem(voiceDraftKey('alpha'))).toBeNull();
    w.fail();
    let saved = true;
    await act(async () => {
      release();
      saved = await running;
    });
    expect(saved).toBe(false);
    expect(sessionStorage.getItem(voiceDraftKey('alpha'))).toBeNull();
    expect(w.sent).toHaveLength(1);
  });
  it('keeps a failed edit through reload and retries with the same operation identity and form', async () => {
    const w = world();
    let page = await mount(<w.Form enabled />);
    w.fail();
    await act(() => {
      w.saves.edit('one', answer('Logo'));
    });
    let saved = true;
    await act(async () => {
      saved = await w.saves.flush();
    });
    expect(saved).toBe(false);
    expect(w.saves.failed.get('one')).toContain('Your answer remains in this browser');
    const intent = w.sent[0]?.['operationId'];
    expect(intent).toBeTypeOf('string');
    expect(w.sent[0]?.['form']).toBe('website_onboarding');
    await page.unmount();
    page = await mount(<w.Form enabled />);
    expect(w.saves.drafts['one']).toEqual(answer('Logo'));
    w.recover();
    await act(async () => {
      saved = await w.saves.flush();
    });
    expect(saved).toBe(true);
    expect(w.sent[1]?.['operationId']).toBe(intent);
    expect(w.saves.drafts).toEqual({});
    expect(w.saves.failed.size).toBe(0);
    await page.unmount();
  });

  it('sends the latest edit last while an earlier one is in flight', async () => {
    const w = world();
    await mount(<w.Form enabled />);
    let open!: () => void;
    w.hold(
      new Promise<void>((resolve) => {
        open = resolve;
      }),
    );
    await act(() => {
      w.saves.edit('one', answer('Earlier'));
    });
    let flush!: Promise<boolean>;
    await act(() => {
      flush = w.saves.flush();
    });
    await act(() => {
      w.saves.edit('one', answer('Later'));
    });
    await act(async () => {
      open();
      await flush;
    });
    await act(async () => {
      await w.saves.flush();
    });
    expect(w.sent.map((body) => (body['value'] as { main: string }).main)).toEqual([
      'Earlier',
      'Later',
    ]);
    expect(w.sent[0]?.['operationId']).not.toBe(w.sent[1]?.['operationId']);
    expect(w.saves.drafts).toEqual({});
  });

  it('the preview sends nothing, and departure cancels queued saves', async () => {
    const w = world();
    let page = await mount(<w.Form enabled={false} />);
    await act(async () => {
      w.saves.edit('one', answer('Held'));
      await w.saves.flush();
    });
    expect(w.sent).toEqual([]);
    await page.unmount();
    page = await mount(<w.Form enabled />);
    await act(() => {
      w.saves.edit('one', answer('Leaving'));
    });
    await page.unmount();
    await new Promise((resolve) => {
      setTimeout(resolve, 700);
    });
    expect(w.sent).toEqual([]);
  });
});
