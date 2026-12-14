// SPDX-License-Identifier: AGPL-3.0-only
//
// A gated send whose time is capped at its deadline (bounded custody dispatch)
// writes nothing before its socket connects. When that time runs out in the
// lookup or the connect, nothing reached the provider: the answer is `lapsed`,
// which custody releases as unsent, never `timeout`, which it holds as
// uncertain. A send whose own time ends before its deadline keeps `timeout`.

import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { parseDestinations, send } from '../../packages/core-custody/src/egress.ts';
import { chatRequest } from './model-agent-world.ts';

let server: Server | undefined;
const held: Socket[] = [];

afterEach(async () => {
  for (const socket of held.splice(0)) socket.destroy();
  const closing = server;
  server = undefined;
  if (closing === undefined) return;
  await new Promise<void>((done) => {
    closing.close(() => done());
  });
});

/** A TCP listener that accepts and never speaks: a TLS handshake to it never completes. */
async function silentListener(): Promise<number> {
  server = createServer((socket) => held.push(socket));
  await new Promise<void>((done) => {
    server?.listen(0, '127.0.0.1', done);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

function destinationsAt(origin: string) {
  const parsed = parseDestinations([{ key: 'ollama', origin }]);
  if (!parsed.ok) throw new Error(`the case listed a malformed destination: ${parsed.code}`);
  return parsed.destinations;
}

describe('a deadline reached before the connect', () => {
  it('a lookup still running at the deadline is lapsed', async () => {
    const deadlineAt = Date.now() + 300;
    const written: string[] = [];
    const outcome = await send(
      destinationsAt('http://models.example.com'),
      chatRequest({}, { timeoutMs: deadlineAt - Date.now() }),
      null,
      async () => await new Promise<never>(() => {}),
      undefined,
      { deadlineAt, onWritten: () => written.push('written') },
    );
    expect(outcome).toStrictEqual({ ok: false, fault: 'lapsed', status: null });
    expect(written).toStrictEqual([]);
  });

  it('a TLS handshake still running at the deadline is lapsed', async () => {
    const port = await silentListener();
    const deadlineAt = Date.now() + 300;
    const written: string[] = [];
    const outcome = await send(
      destinationsAt(`https://127.0.0.1:${port}`),
      chatRequest({}, { timeoutMs: deadlineAt - Date.now() }),
      null,
      undefined,
      undefined,
      { deadlineAt, onWritten: () => written.push('written') },
    );
    expect(outcome).toStrictEqual({ ok: false, fault: 'lapsed', status: null });
    expect(written).toStrictEqual([]);
  });

  it('a send whose own time ends well before its deadline keeps timeout', async () => {
    const port = await silentListener();
    const outcome = await send(
      destinationsAt(`https://127.0.0.1:${port}`),
      chatRequest({}, { timeoutMs: 200 }),
      null,
      undefined,
      undefined,
      { deadlineAt: Date.now() + 60_000 },
    );
    expect(outcome).toStrictEqual({ ok: false, fault: 'timeout', status: null });
  });
});
