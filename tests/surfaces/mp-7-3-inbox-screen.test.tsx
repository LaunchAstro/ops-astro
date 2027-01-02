// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-7-3 on the application: `/inbox/` is a route of its own, drawn from
// INB-1's `inbox.read` and nothing else, and the dock's
// Notifications tab reaches it (CS-7.39). The kit panel's own lines are
// `mp-7-3-notifications*.test.tsx`; the server's crossings are
// `mp-7-3-inbox-isolation.test.tsx`.

import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { dockTabs } from '../../apps/web/src/panels.ts';
import { matchRoute, pathTo } from '../../apps/web/src/routes.ts';
import { SCREENS } from '../../apps/web/src/screen-registry.tsx';
import { mount, settle, type Mounted } from './mount.tsx';

type Draw = (context: Record<string, unknown>) => ReactElement;

/** The inbox's screen, looked up as the application looks it up. */
const drawInbox = (): Draw | undefined =>
  (SCREENS as unknown as Readonly<Record<string, Draw | undefined>>)['agency:inbox'];

const entry = (id: string, key: string, over: Record<string, unknown> = {}) => ({
  id,
  reason: 'assignment',
  workState: 'open',
  access: 'readable',
  owed: true,
  counted: true,
  raisedAt: `2026-09-30T0${id}:00:00.000Z`,
  closedAt: null,
  seenAt: null,
  lastDelivery: null,
  task: { key, title: `Task ${key}` },
  ...over,
});

/** Opening an assignment takes it off: stamped seen, and closed. */
const CLEARED = ['/api/b/alpha/inbox/seen', '/api/b/alpha/inbox/mark_read'];

const INBOX = [
  entry('1', 'T-1'),
  entry('2', 'T-2', { reason: 'mention' }),
  entry('3', 'T-3', { reason: 'run_finished', owed: false, counted: false }),
];

const reply = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** A client whose server answers the two inbox reads, recording every call. */
function served(
  owed: number,
  inbox: readonly unknown[] = INBOX,
): { client: OperationsClient; calls: string[] } {
  const calls: string[] = [];
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path.endsWith('/inbox/read')) return Promise.resolve(reply({ ok: true, inbox }));
      if (path.endsWith('/inbox/count')) return Promise.resolve(reply({ ok: true, owed }));
      return Promise.resolve(new Response('{}', { status: 404 }));
    },
  });
  return { client, calls };
}

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

describe('MP-7-3 inbox one list', () => {
  it('/me/notifications/ is its own route, its list and its owed figure drawn from inbox.read alone', async () => {
    expect(matchRoute('/me/notifications/')?.id).toBe('agency:inbox');
    const draw = drawInbox();
    // Two rows are owed and new; the server's own count says five and is not asked.
    const { client, calls } = served(5);
    const opened: string[] = [];
    view = await mount(
      (draw as Draw)({
        client,
        grantKey: 'alpha:ada',
        params: {},
        notice: null,
        storage: null,
        navigate: (path: string) => opened.push(path),
      }),
    );
    await settle();
    await settle();
    expect(view.find('h1')?.textContent).toBe('My notifications');
    expect(view.all('[role="tablist"]')).toHaveLength(1);
    expect(view.all('a.nt__row').map((row) => row.getAttribute('href'))).toEqual([
      '/task/T-2',
      '/task/T-1',
      '/task/T-3',
    ]);
    expect(view.find('.nt__sum b')?.textContent).toBe('2');
    // Beside the one read, only the unread tasks its filter lists (#4059), the tab's live
    // stream (C4 notifications live) and, where none is served, its Realtime token (#1277).
    expect(calls.toSorted()).toEqual([
      '/api/b/alpha/inbox/read',
      '/api/b/alpha/live',
      '/api/b/alpha/live/realtime',
      '/api/b/alpha/task/unread',
    ]);

    // A row opens its own task through the application's navigation.
    await view.click('a[href="/task/T-1"]');
    expect(opened).toEqual(['/task/T-1']);
    await settle();
    expect(calls.slice(-3)).toEqual(expect.arrayContaining(CLEARED));
  });

  it("the dock's Notifications tab opens My notifications, the screen at /me/notifications/", () => {
    const tab = dockTabs().find((each) => each.id === 'notifs');
    expect(tab).toMatchObject({ label: 'Notifications', icon: 'bell', route: 'agency:inbox' });
    expect(tab === undefined ? null : pathTo(tab.route)).toBe('/me/notifications/');
  });
});

describe('MP-7-3 client group order', () => {
  it("/inbox/ groups rows under the client inbox.read names, most owed first, then the reader's own work", async () => {
    const zenith = { clientId: 'c-zenith', name: 'Zenith Physio' };
    const summit = { clientId: 'c-summit', name: 'Summit Allied' };
    const { client } = served(3, [
      entry('1', 'T-1', { client: zenith }),
      entry('2', 'T-2', { client: summit }),
      entry('3', 'T-3', { client: summit }),
      // Owed like Zenith's one row and older, so it follows it though its name sorts first.
      entry('4', 'T-4', { raisedAt: '2026-09-29T09:00:00.000Z' }),
    ]);
    view = await mount(
      (drawInbox() as Draw)({
        client,
        grantKey: 'alpha:ada',
        params: {},
        notice: null,
        storage: null,
        navigate: () => {},
      }),
    );
    await settle();
    await settle();
    const heads = view.all('.nt__grp').map((group) => ({
      name: group.querySelector('.nt__gname')?.textContent,
      rows: [...group.querySelectorAll('a.nt__row')].map((row) => row.getAttribute('href')),
    }));
    expect(heads).toEqual([
      { name: 'Summit Allied', rows: ['/task/T-3', '/task/T-2'] },
      { name: 'Zenith Physio', rows: ['/task/T-1'] },
      { name: 'Your work', rows: ['/task/T-4'] },
    ]);
    // A client head opens that client in the Clients panel (CS-7.29); the reader's own work stays a name.
    expect(view.all('a.nt__gname').map((head) => head.getAttribute('href'))).toEqual([
      '/clients/?client=c-summit',
      '/clients/?client=c-zenith',
    ]);
  });
});
