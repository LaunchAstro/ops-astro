// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2617: once the server refuses an owner (business, person, session) the
// bell's count, the Team tab's count or the frame's keys, the screens stop
// asking it again for that owner, whichever face is open; a new owner asks
// again. The scenarios are Sol's from #2611 (S2611-1..4).

import { act, createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useOwedCount, useTeamUnread } from '../../apps/web/src/data/dock-counts.ts';
import { useHeldKeys } from '../../apps/web/src/data/held-keys.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { Session } from '../../apps/web/src/session/token.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json, open, session, settle } from './mp-2-1-support.tsx';

const COUNTS = ['/inbox/count', '/chat/conversations'] as const;
const KEYS = '/session/capabilities';

const refusal = (): Response =>
  json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403);
const five = (end: string): Response =>
  json(
    end === '/inbox/count'
      ? { ok: true, owed: 5 }
      : { ok: true, conversations: [{ id: 'c', members: [{ id: 'p' }], unread: 5 }] },
  );
const face = (name: string): string => `.appbar .facesw button[data-face="${name}"]`;
const online = async (): Promise<void> => {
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

/** Every path the App asked, and how many asks ended in `end`. */
function asked() {
  const paths: string[] = [];
  const count = (end: string): number => paths.filter((path) => path.endsWith(end)).length;
  return { paths, count };
}

function KeysProbe(props: {
  readonly client: OperationsClient;
  readonly agency?: boolean;
}): ReactElement {
  useHeldKeys(props.client, props.agency ?? true);
  return createElement('output');
}

async function faceTrip(view: Mounted): Promise<void> {
  await view.click(face('client'));
  await settle();
  await view.click(face('agency'));
  await settle();
}

describe('S2611-1: refused counts are asked once per owner across a face trip', () => {
  it('asks the bell and Team counts once each after both are refused, there and back', async () => {
    const { paths, count } = asked();
    const fetch = ((url: string | URL) => {
      const path = String(url);
      paths.push(path);
      if (path.endsWith(KEYS)) return Promise.resolve(json({ ok: true, grants: [] }));
      if (COUNTS.some((end) => path.endsWith(end))) return Promise.resolve(refusal());
      return new Promise<Response>(() => {});
    }) as typeof globalThis.fetch;
    const { view } = await open('/clients/acme-dental/', { fetch });
    live.push(view);
    await settle();
    await faceTrip(view);
    await online();
    expect(COUNTS.map((end) => count(end))).toEqual([1, 1]);
  });
});

describe('S2611-2: a refused keys read is asked once per owner across a face trip', () => {
  it('asks session.capabilities once after it is refused, there and back', async () => {
    const { paths, count } = asked();
    const fetch = ((url: string | URL) => {
      const path = String(url);
      paths.push(path);
      if (path.endsWith(KEYS)) return Promise.resolve(refusal());
      return new Promise<Response>(() => {});
    }) as typeof globalThis.fetch;
    const { view } = await open('/clients/acme-dental/', { fetch });
    live.push(view);
    await settle();
    await faceTrip(view);
    expect(count(KEYS)).toBe(1);
  });

  it('still asks a failed keys read again: only a refusal is kept', async () => {
    const { paths, count } = asked();
    const fetch = ((url: string | URL) => {
      const path = String(url);
      paths.push(path);
      if (path.endsWith(KEYS)) return Promise.resolve(json({ message: 'down' }, 503));
      return new Promise<Response>(() => {});
    }) as typeof globalThis.fetch;
    const { view } = await open('/clients/acme-dental/', { fetch });
    live.push(view);
    await settle();
    await faceTrip(view);
    expect(count(KEYS)).toBe(2);
  });
});

describe('S2611-3: a late refusal outranks a newer figure', () => {
  const alpha: Session = session('alpha');
  it.each([
    ['bell', '/inbox/count', useOwedCount],
    ['Team', '/chat/conversations', useTeamUnread],
  ] as const)('the %s count clears and is not asked again', async (_, end, useCount) => {
    const answers: ((answer: Response) => void)[] = [];
    const fetch = ((url: string | URL) =>
      new Promise<Response>((resolve) => {
        if (String(url).endsWith(end)) answers.push(resolve);
      })) as typeof globalThis.fetch;
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      sessionId: 's-1',
      signedIn: true,
      fetch,
    });
    let shown: number | null = null;
    function Probe(): ReactElement {
      shown = useCount(client, alpha, true);
      return createElement('output', {}, String(shown));
    }
    live.push(await mount(createElement(Probe)));
    await settle();
    await online();
    expect(answers).toHaveLength(2);
    answers[1]?.(five(end));
    await settle();
    expect(shown).toBe(5);
    answers[0]?.(refusal());
    await settle();
    expect(shown).toBeNull();
    await online();
    expect(answers).toHaveLength(2);
  });
});

describe('S2611-4: a refusal landing on the client face leaves no figure on return', () => {
  it('draws neither badge back on the agency face, and asks no more', async () => {
    const reads = new Map<string, number>();
    const pending: ((answer: Response) => void)[] = [];
    const fetch = ((url: string | URL) => {
      const path = String(url);
      const end = COUNTS.find((each) => path.endsWith(each));
      if (end !== undefined) {
        const n = (reads.get(end) ?? 0) + 1;
        reads.set(end, n);
        if (n === 1) return Promise.resolve(five(end));
        if (n === 2) {
          return new Promise<Response>((resolve) => {
            pending.push(resolve);
          });
        }
        return Promise.resolve(refusal());
      }
      if (path.endsWith(KEYS)) return Promise.resolve(json({ ok: true, grants: [] }));
      return new Promise<Response>(() => {});
    }) as typeof globalThis.fetch;
    const { view } = await open('/clients/acme-dental/', { fetch });
    live.push(view);
    await settle();
    // The bell's figure, and the Team tab's dot: five messages, none naming the reader (#4057).
    const badges = (): number =>
      view.all('.dock__tab[aria-label*="5 unread"], .dock__tab[aria-label*="Team, new messages"]')
        .length;
    expect(badges()).toBe(2);
    await online();
    expect(pending).toHaveLength(2);
    await view.click(face('client'));
    await settle();
    for (const answer of pending) answer(refusal());
    await settle();
    await view.click(face('agency'));
    await settle();
    await online();
    expect(badges()).toBe(0);
    expect(Object.fromEntries(reads)).toEqual({ '/inbox/count': 2, '/chat/conversations': 2 });
  });
});

/** One owner's client, as `App.tsx` builds one per session; every ask is kept. */
function ownerOf(businessKey: string, asks: string[]) {
  const signedIn: Session = session(businessKey);
  const client = new OperationsClient({
    origin: '',
    businessKey,
    signedIn: true,
    sessionId: `s-${businessKey}`,
    fetch: ((url: string | URL) => {
      asks.push(String(url));
      return Promise.resolve(refusal());
    }) as typeof globalThis.fetch,
  });
  return { client, session: signedIn };
}

type Owner = ReturnType<typeof ownerOf>;

function CountsProbe(props: { readonly owner: Owner; readonly agency: boolean }): ReactElement {
  useOwedCount(props.owner.client, props.owner.session, props.agency);
  useTeamUnread(props.owner.client, props.owner.session, props.agency);
  return createElement('output');
}

describe('a new owner asks again', () => {
  it('a business switch asks the refused counts again, once', async () => {
    const asks: string[] = [];
    const alpha = ownerOf('alpha', asks);
    const page = await mount(createElement(CountsProbe, { owner: alpha, agency: true }));
    live.push(page);
    await settle();
    await page.render(createElement(CountsProbe, { owner: alpha, agency: false }));
    await page.render(createElement(CountsProbe, { owner: alpha, agency: true }));
    await online();
    const bravo = ownerOf('bravo', asks);
    await page.render(createElement(CountsProbe, { owner: bravo, agency: true }));
    await settle();
    await online();
    const of = (business: string): number[] =>
      COUNTS.map((end) => asks.filter((path) => path === `/api/b/${business}${end}`).length);
    expect([of('alpha'), of('bravo')]).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });

  it('a business switch asks the refused keys again, once', async () => {
    const asks: string[] = [];
    const alpha = ownerOf('alpha', asks);
    const page = await mount(createElement(KeysProbe, { client: alpha.client }));
    live.push(page);
    await settle();
    await page.render(createElement(KeysProbe, { client: alpha.client, agency: false }));
    await page.render(createElement(KeysProbe, { client: alpha.client }));
    await settle();
    await page.render(createElement(KeysProbe, { client: ownerOf('bravo', asks).client }));
    await settle();
    expect(asks.filter((path) => path.endsWith(KEYS))).toEqual([
      `/api/b/alpha${KEYS}`,
      `/api/b/bravo${KEYS}`,
    ]);
  });
});
