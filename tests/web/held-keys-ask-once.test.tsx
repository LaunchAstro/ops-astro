// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2579, Sol S2611-2: the frame's keys, once answered, are asked once per
// client. Leaving for the client face and coming back does not ask again. A
// refused read is kept per owner too: refused-reads-per-owner.test.tsx (#2617).

import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { useHeldKeys } from '../../apps/web/src/data/held-keys.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';

const SESSION_ID = 's-1';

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
    sessionId: SESSION_ID,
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

describe('the frame asks one client for its keys once', () => {
  it('reads the answered keys once across a trip to the client face', async () => {
    const { client, count } = clientOf(() =>
      Promise.resolve(Response.json({ ok: true, grants: [] })),
    );
    function Probe(props: { readonly agency: boolean }): ReactElement {
      useHeldKeys(client, props.agency);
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
  });
});
