// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2579, Sol S2611-1..3: for one owner (the same client and session), the
// frame's keys read and a refused count are asked once. Leaving for the client
// face and coming back asks neither again, and a refusal that answers after a
// newer success still stops the count from asking.

import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { useHeldKeys } from '../../apps/web/src/data/held-keys.ts';
import {
  nudgeTeamUnread,
  useOwedCount,
  useTeamUnread,
} from '../../apps/web/src/data/dock-counts.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';

const SESSION = { token: 'tok', businessKey: 'alpha', email: 'mia@alpha.local', sessionId: 's-1' };
const refusal = (): Response =>
  Response.json(
    { refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] },
    { status: 403 },
  );

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop
    await page.unmount();
  }
});

function clientOf(answer: (path: string) => Promise<Response>) {
  const asked: string[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    sessionId: SESSION.sessionId,
    fetch: ((url: string | URL) => {
      const path = String(url);
      asked.push(path);
      return answer(path);
    }) as typeof globalThis.fetch,
  });
  const count = (end: string): number => asked.filter((path) => path.endsWith(end)).length;
  return { client, count };
}

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      // eslint-disable-next-line no-await-in-loop
      await Promise.resolve();
    }
  });
};

describe('one owner is asked once', () => {
  it('reads the keys and a refused count once across a trip to the client face', async () => {
    const { client, count } = clientOf((path) =>
      Promise.resolve(
        path.endsWith('/session/capabilities')
          ? Response.json({ ok: true, grants: [] })
          : refusal(),
      ),
    );
    function Probe(props: { readonly agency: boolean }): ReactElement {
      useHeldKeys(client, props.agency);
      useOwedCount(client, SESSION, props.agency);
      useTeamUnread(client, SESSION, props.agency);
      return createElement('output');
    }
    const page = await mount(createElement(Probe, { agency: true }));
    live.push(page);
    await settle();
    await page.render(createElement(Probe, { agency: false }));
    await settle();
    await page.render(createElement(Probe, { agency: true }));
    await settle();
    expect(count('/session/capabilities')).toBe(1);
    expect(count('/inbox/count')).toBe(1);
    expect(count('/chat/conversations')).toBe(1);
  });
});

describe('a late refusal', () => {
  it('stops asking after a refusal that answers behind a newer success', async () => {
    const answers: ((response: Response) => void)[] = [];
    const { client, count } = clientOf(
      (path) =>
        new Promise<Response>((resolve) => {
          // Only the Team figure's reads are answered by hand; the stream stays open.
          if (path.endsWith('/chat/conversations')) answers.push(resolve);
        }),
    );
    let shown: number | null = null;
    function Probe(): ReactElement {
      shown = useTeamUnread(client, SESSION, true);
      return createElement('output');
    }
    const page = await mount(createElement(Probe));
    live.push(page);
    await settle();
    await act(() => nudgeTeamUnread(client));
    expect(answers).toHaveLength(2);
    answers[1]?.(
      Response.json({ ok: true, conversations: [{ id: 'c', members: [{ id: 'p' }], unread: 5 }] }),
    );
    await settle();
    answers[0]?.(refusal());
    await settle();
    await act(() => nudgeTeamUnread(client));
    await settle();
    expect(count('/chat/conversations')).toBe(2);
    expect(shown).toBeNull();
  });
});
