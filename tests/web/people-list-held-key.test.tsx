// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2605: the Tasks dock's vocabulary reads `person.list` on the floor. A
// person whose keys, as the frame read them, hold no `person:read` is not
// asked for it again on every floor tick; a person who holds it still gets
// the list. The server stays the authority: the frame's keys only decide
// whether to ask.

import { act, createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useHeldKeys } from '../../apps/web/src/data/held-keys.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { useTodoVocabulary } from '../../apps/web/src/screens/todos/typed-scope.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json, open, settle, silent } from './mp-2-1-support.tsx';

const PEOPLE = '/person/list';
const TASK_KEYS = [
  { collection: 'task', action: 'read' },
  { collection: 'task', action: 'write' },
  { collection: 'time', action: 'write' },
];
const WITH_PEOPLE = [...TASK_KEYS, { collection: 'person', action: 'read' }];

const refusal = (): Response =>
  json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: ['person:read'], fixes: [] }, 403);

/** The floor's next tick: it re-reads at once on coming back online. */
const tick = async (): Promise<void> => {
  await act(() => window.dispatchEvent(new Event('online')));
  await settle();
};

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop
    await page.unmount();
  }
});

/** A server that answers the keys and the people list as one person here holds them. */
function serverFor(grants: readonly { collection: string; action: string }[]) {
  const asked: string[] = [];
  const holds = grants.some((grant) => grant.collection === 'person' && grant.action === 'read');
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const path = String(url);
    asked.push(path);
    if (path.endsWith('/session/capabilities')) return Promise.resolve(json({ ok: true, grants }));
    if (path.endsWith(PEOPLE)) {
      return Promise.resolve(
        holds ? json({ ok: true, persons: [{ personId: 'p-2', name: 'Noah Lee' }] }) : refusal(),
      );
    }
    if (path.endsWith('/client/list')) return Promise.resolve(json({ ok: true, clients: [] }));
    return silent(url, init);
  }) as typeof globalThis.fetch;
  const people = (): number => asked.filter((path) => path.endsWith(PEOPLE)).length;
  return { fetch, people };
}

describe('the Tasks dock asks for the people list only while the key may be held', () => {
  it('a person without person:read sees no second people list request over several floor ticks', async () => {
    const server = serverFor(TASK_KEYS);
    const { view } = await open('/clients/acme-dental/', { fetch: server.fetch });
    live.push(view);
    await settle();
    await view.click('.dock__tab[data-panel="todos"]');
    await settle();
    const first = server.people();
    expect(first).toBeLessThanOrEqual(1);
    for (let floor = 0; floor < 4; floor += 1) {
      // eslint-disable-next-line no-await-in-loop -- one floor tick after another.
      await tick();
    }
    expect(server.people()).toBe(first);
  });
});

describe('the vocabulary still asks a holder, and anyone while the keys are unknown', () => {
  it('a person who holds person:read still gets the list, and the floor still reads it', async () => {
    const server = serverFor(WITH_PEOPLE);
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      sessionId: 's-1',
      fetch: server.fetch,
    });
    let names: readonly string[] = [];
    function Dock(): ReactElement {
      useHeldKeys(client, true);
      names = useTodoVocabulary(client, 'alpha:p-1').people.map((each) => each.name);
      return createElement('output');
    }
    live.push(await mount(createElement(Dock)));
    await settle();
    expect(names).toEqual(['Noah Lee']);
    const before = server.people();
    await tick();
    expect(server.people()).toBeGreaterThan(before);
  });

  it('while the keys are not known the list is asked as before', async () => {
    const server = serverFor(TASK_KEYS);
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      sessionId: 's-1',
      fetch: server.fetch,
    });
    function Screen(): ReactElement {
      useTodoVocabulary(client, 'alpha:p-1');
      return createElement('output');
    }
    live.push(await mount(createElement(Screen)));
    await settle();
    expect(server.people()).toBe(1);
  });
});
