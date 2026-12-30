// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3379: a tab keeps the photos it was sent and names them when it asks again, so
// an unchanged one is not sent twice, and following another topic, as opening a
// task does, asks for no directory at all.

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Avatar } from '../../packages/ui/src/index.ts';
import { hubOf } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { StaffDirectory } from '../../apps/web/src/staff-directory.tsx';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const PHOTOS = {
  [`${'a'.repeat(64)}`]: 'data:image/jpeg;base64,AAAA',
  [`${'b'.repeat(64)}`]: 'data:image/jpeg;base64,BBBB',
} as const;
const [ONE, TWO] = Object.keys(PHOTOS) as [string, string];

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

/** The API: fifteen staff, each with the photo of `version`, and the tab's one live stream. */
function server() {
  const state = { version: ONE };
  const asked: { readonly knownPhotos?: readonly string[] }[] = [];
  const answers: string[] = [];
  const joins: string[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const fetch: typeof globalThis.fetch = (input, init) => {
    const at = String(input);
    if (at.includes('/live')) {
      joins.push(at);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
        },
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      );
    }
    if (!at.endsWith('/account/profiles')) return new Promise<Response>(() => {});
    const body = JSON.parse(String(init?.body)) as (typeof asked)[number];
    asked.push(body);
    const held = body.knownPhotos?.includes(state.version) === true;
    const profiles = Array.from({ length: 15 }, (_, n) => ({
      personId: `p-${String(n)}`,
      actorId: `a-${String(n)}`,
      name: `Person ${String(n)}`,
      pronunciation: '',
      about: '',
      photo: held ? null : PHOTOS[state.version],
      photoVersion: state.version,
      timeZone: null,
    }));
    const answer = { personId: 'p-0', profiles };
    answers.push(JSON.stringify(answer));
    return Promise.resolve(Response.json(answer));
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const send = async (event: string, topic: string): Promise<void> => {
    await act(async () => {
      stream?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${topic}\n\n`));
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    await settle();
  };
  return { client, state, asked, answers, joins, send, drop: () => stream?.close() };
}

const directory = (client: OperationsClient, grantKey = 'alpha:ana') => (
  <StaffDirectory client={client} grantKey={grantKey} name="Ana">
    <Avatar name="Person 3" personId="p-3" />
  </StaffDirectory>
);
const refresh = async (): Promise<void> => {
  await act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await settle();
};
const shown = (): string | null | undefined => view?.find('.av img')?.getAttribute('src');

it('names the photos it holds, draws them, and is sent one again only when it changed', async () => {
  const api = server();
  view = await mount(directory(api.client));
  await settle();
  expect(api.asked[0]).not.toHaveProperty('knownPhotos');
  expect(shown()).toBe(PHOTOS[ONE]);

  await refresh();
  expect(api.asked.at(-1)?.knownPhotos).toEqual([ONE]);
  expect(api.answers.at(-1)).not.toContain('data:image');
  expect(shown()).toBe(PHOTOS[ONE]);

  api.state.version = TWO;
  await refresh();
  expect(shown()).toBe(PHOTOS[TWO]);
  await refresh();
  // The one nobody has any more is let go.
  expect(api.asked.at(-1)?.knownPhotos).toEqual([TWO]);
  expect(shown()).toBe(PHOTOS[TWO]);
});

it('another reader in the same tab starts with none', async () => {
  const api = server();
  view = await mount(directory(api.client));
  await settle();
  await view.render(directory(api.client, 'alpha:bo'));
  await settle();
  expect(api.asked.at(-1)).not.toHaveProperty('knownPhotos');
  expect(shown()).toBe(PHOTOS[ONE]);
});

it('opening a task joins the stream anew and reads no directory; coming back from an outage does', async () => {
  const api = server();
  view = await mount(directory(api.client));
  await settle();
  await api.send('resync', 'board');
  const read = api.asked.length;
  expect(read).toBeGreaterThan(0);

  const joined = api.joins.length;
  const leave = hubOf(api.client).follow('task:t-1', () => {});
  await vi.waitFor(() => {
    expect(api.joins.length).toBe(joined + 1);
  });
  await api.send('resync', 'board');
  await api.send('resync', 'task:t-1');
  expect(api.asked).toHaveLength(read);

  await act(async () => {
    api.drop();
    await vi.waitFor(
      () => {
        expect(api.joins.length).toBe(joined + 2);
      },
      { timeout: 5000 },
    );
  });
  await api.send('resync', 'board');
  expect(api.asked).toHaveLength(read + 1);
  leave();
}, 10_000);
