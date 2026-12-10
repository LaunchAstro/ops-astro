// SPDX-License-Identifier: AGPL-3.0-only
//
// Custody's media store send (`object-send.ts`) holds its own socket, so it
// is on AW-01's closed list of network sites; this is what it may reach. The
// store's name is resolved once and checked: an answer holding a metadata,
// link-local or unspecified address, alone or beside a good one, is refused
// with nothing sent, as is such an address written as the origin itself. The
// socket then takes only the checked addresses: a resolver that would answer
// differently the second time is never asked again, and the request lands
// on the address that was checked.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Resolve } from '../../packages/core-custody/src/egress.ts';
import { sendObject, type ObjectRequest } from '../../packages/core-custody/src/object-send.ts';

let server: Server;
let port = 0;
let reached = 0;

beforeAll(async () => {
  server = createServer((_request, response) => {
    reached += 1;
    response.writeHead(200);
    response.end('ok');
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

const requestTo = (origin: string): ObjectRequest => ({
  method: 'GET',
  url: new URL(`${origin}/media/object`),
  headers: {},
  body: '',
  deadlineAt: Date.now() + 5_000,
  mostBytes: 1_024,
});

/** A resolver answering each lookup in turn from `answers`, counting the lookups. */
function resolverOf(...answers: (readonly string[])[]): { resolve: Resolve; asked: () => number } {
  let asked = 0;
  const resolve: Resolve = async (_hostname) => {
    const answer = answers[Math.min(asked, answers.length - 1)] ?? [];
    asked += 1;
    return await Promise.resolve(answer.map((address) => ({ address, family: 4 })));
  };
  return { resolve, asked: () => asked };
}

it.each([
  ['a metadata address', ['169.254.169.254']],
  ['an unspecified address', ['0.0.0.0']],
  ['a good address beside a link-local one', ['127.0.0.1', '169.254.1.1']],
])('a store name resolving to %s is refused and nothing is sent', async (_, answer) => {
  const before = reached;
  const { resolve } = resolverOf(answer);
  expect(await sendObject(requestTo(`http://store.test:${port}`), resolve)).toEqual({
    ok: false,
    fault: 'forbidden',
    sent: false,
  });
  expect(reached).toBe(before);
});

it('a metadata address written as the origin itself is refused without a lookup', async () => {
  const { resolve, asked } = resolverOf(['127.0.0.1']);
  expect(await sendObject(requestTo(`http://169.254.169.254:${port}`), resolve)).toEqual({
    ok: false,
    fault: 'forbidden',
    sent: false,
  });
  expect(asked()).toBe(0);
});

it('the socket takes only the checked address: a resolver that would answer otherwise is never asked again', async () => {
  const before = reached;
  // Checked once as loopback; a second lookup would point at the metadata service.
  const { resolve, asked } = resolverOf(['127.0.0.1'], ['169.254.169.254']);
  const reply = await sendObject(requestTo(`http://store.test:${port}`), resolve);
  expect(reply).toMatchObject({ ok: true, status: 200 });
  expect(asked()).toBe(1);
  expect(reached).toBe(before + 1);
});
