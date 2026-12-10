// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore, tabStorage } from '../../apps/web/src/session/token.ts';
import { pathOf } from '../../packages/core-wire/src/index.ts';
import { mount, settle } from './mount.tsx';
import { ask, track, unmountAll } from './mp-7-11-drawer-fixtures.tsx';

afterEach(unmountAll);

const INPUT = '[data-assistant="input"]';
const CONVERSATION = '44444444-4444-4444-8444-444444444444';
const MODEL = { id: 'replay-1', provider: 'replay', reach: 'local', ceilingMinor: 500 };

function answerStream() {
  const encoder = new TextEncoder();
  const channel = new TransformStream<Uint8Array, Uint8Array>();
  const writer = channel.writable.getWriter();
  return {
    body: channel.readable,
    piece: (seq: number) =>
      writer.write(encoder.encode(`event: piece\nid: ${String(seq)}\ndata: word \n\n`)),
    finish: async () => {
      await writer.write(
        encoder.encode(
          `event: outcome\ndata: ${JSON.stringify({ recordId: CONVERSATION, revision: 2 })}\n\n`,
        ),
      );
      await writer.close();
    },
  };
}

function heldResponse() {
  let release: ((response: Response) => void) | undefined;
  const sent = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { sent, release: (response: Response) => release?.(response) };
}

function transport() {
  const stream = answerStream();
  const refreshed = heldResponse();
  let modelReads = 0;
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = async (url) => {
    const path = String(url);
    calls.push(path);
    if (path.endsWith(pathOf('conversation.models'))) {
      modelReads += 1;
      // The new tab's model list lands after dictation starts.
      if (modelReads === 3) return await refreshed.sent;
      return Response.json({ ok: true, models: [MODEL], chosen: null });
    }
    if (path.endsWith(pathOf('conversation.start'))) {
      return Response.json({
        recordId: CONVERSATION,
        revision: 1,
        detail: { conversationId: CONVERSATION },
      });
    }
    if (path.endsWith(pathOf('conversation.message'))) {
      return new Response(stream.body, { headers: { 'content-type': 'text/event-stream' } });
    }
    return Response.json({}, { status: 503 });
  };
  return {
    fetch,
    calls,
    piece: stream.piece,
    finish: stream.finish,
    models: () =>
      refreshed.release(
        Response.json({ ok: true, models: [{ ...MODEL, label: 'Refreshed model' }], chosen: null }),
      ),
  };
}

async function app(fetch: typeof globalThis.fetch) {
  sessionStorage.setItem(
    'ops-astro.session',
    JSON.stringify({ portal: null, token: 'tok', businessKey: 'alpha', email: 'mia@alpha.local' }),
  );
  const page = track(
    await mount(
      <App
        path="/settings"
        navigate={() => {}}
        sessions={new SessionStore(tabStorage())}
        gotrueUrl="http://identity.invalid"
        apiOrigin=""
        fetch={fetch}
        storage={tabStorage()}
      />,
    ),
  );
  await page.click('[aria-label="Open Agent"]');
  return page;
}

it('keeps dictation focused when the real client streams another conversation and refreshes models', async () => {
  const api = transport();
  const page = await app(api.fetch);
  await ask(page, 'Start the first conversation');
  await settle();
  await ask(page, 'Stream a reply');
  await page.click('[data-assistant="new"]');
  await page.type(INPUT, 'Before after');
  const input = page.host.querySelector(INPUT) as HTMLInputElement;
  input.focus();
  input.setSelectionRange(7, 7);
  for (let seq = 0; seq < 30; seq += 1) {
    // eslint-disable-next-line no-await-in-loop -- each delivered chunk completes before the next
    await act(async () => {
      await api.piece(seq);
      if (seq === 10) api.models();
      await Promise.resolve();
    });
    expect(page.host.querySelector(INPUT)).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(7);
    expect(input.selectionEnd).toBe(7);
    expect(input.value).toBe('Before after');
  }
  await act(async () => {
    await api.finish();
  });
  await settle();
  expect(page.host.querySelector(INPUT)).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(7);
  expect(page.find('[data-assistant="model"] option')?.textContent).toBe('Refreshed model');
  await page.click('[data-chat="chat-1"]');
  expect(api.calls.filter((path) => path.endsWith(pathOf('conversation.message')))).toHaveLength(1);
  expect(page.text()).toContain('Kept in this conversation');
});
