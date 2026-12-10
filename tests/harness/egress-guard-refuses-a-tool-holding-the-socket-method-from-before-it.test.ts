// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable no-promise-executor-return -- the reviewer's proof, kept as written */
import { createServer, Socket } from 'node:net';
import { expect, it } from 'vitest';
import { denyEgress } from './deny-egress.ts';

it('the egress guard refuses a tool holding the socket method from before it', async () => {
  const retained = Socket.prototype.connect as (
    this: Socket,
    options: { host: string; port: number },
    listener: () => void,
  ) => Socket;
  const server = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no TCP listener');
  const retainedSocket = () =>
    new Promise<string>((resolve, reject) => {
      const socket = new Socket();
      socket.once('error', reject);
      retained.call(socket, { host: '127.0.0.1', port: address.port }, () => {
        socket.destroy();
        resolve('connected');
      });
    });
  const guard = denyEgress();
  let result: string;
  try {
    result = await retainedSocket().then(
      () => 'connected',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  } finally {
    guard.release();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  expect.soft(result).toMatch(/egress denied/u);
  expect(guard.attempts).toContain(`socket ${address.port}`);
});
