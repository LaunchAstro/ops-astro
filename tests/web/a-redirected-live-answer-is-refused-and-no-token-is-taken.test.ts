// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 3: the live routes follow no redirect, as a command's POST does
// (#1356). The Realtime token is asked through them, so a 307 or 308 must
// never resend the request to another origin, nor take a token that origin
// answers with. Two real HTTP servers on loopback: our API, whose live routes
// redirect, and another origin that answers a token.
//
// Red before the fix: the redirect is followed, the other origin hears the
// mint's request, and the hub joins the channels its token lists.

import { createServer, type Server } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { hubOf } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { FakeRealtime, tokenOf } from '../support/fake-realtime.ts';

const ALPHA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('missing test address');
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

/** Another origin: it answers every request with a token for alpha's board. */
function elsewhere(heard: string[]): Server {
  return createServer((request, response) => {
    heard.push(`${request.method ?? ''} ${request.url ?? ''}`);
    const topic = `live:${ALPHA}:board`;
    const token = tokenOf({
      iss: 'ops-astro-live',
      aud: 'ops-live',
      exp: Math.floor(Date.now() / 1000) + 300,
      ops_live: { b: ALPHA, t: [topic] },
    });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        token,
        exp: Math.floor(Date.now() / 1000) + 300,
        url: 'wss://realtime.test/realtime/v1',
        apiKey: 'publishable-test-key',
        topics: { board: [topic] },
        refused: [],
      }),
    );
  });
}

/** Our API: the stream is the hosted bare 404; every other live route redirects to `to`. */
function api(to: () => string): Server {
  return createServer((request, response) => {
    if ((request.url ?? '').includes('/live?')) {
      response.writeHead(404);
      response.end('Not Found');
      return;
    }
    response.writeHead(307, { location: `${to()}/collect` });
    response.end();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('a redirected live answer is refused, sent nowhere else, and no token is taken', async () => {
  const fake = new FakeRealtime().install();
  const heard: string[] = [];
  const foreign = elsewhere(heard);
  const destination = await listen(foreign);
  const ours = api(() => destination);
  try {
    const origin = await listen(ours);
    const client = new OperationsClient({
      origin,
      businessKey: 'alpha',
      signedIn: true,
      fetch: globalThis.fetch.bind(globalThis),
    });
    const asked = await client.live('realtime', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topics: ['board'] }),
    });
    expect(asked).toBeNull();

    const hub = hubOf(client);
    const stop = hub.follow('board', () => {});
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1_000);
    });
    stop();
    expect(heard, 'the other origin hears nothing').toStrictEqual([]);
    expect(fake.joins, 'no token taken, no channel joined').toStrictEqual([]);
  } finally {
    await Promise.all([close(ours), close(foreign)]);
  }
});
