// SPDX-License-Identifier: AGPL-3.0-only

import childProcess from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { Socket } from 'node:net';
import { expect, it } from 'vitest';
import { recordEgress } from './egress-attempts.ts';

const captured = Socket.prototype.connect;

it('records a swallowed fetch refusal before any packet can arrive and restores fetch', async () => {
  const original = globalThis.fetch;
  const observed = recordEgress();
  try {
    await fetch('http://127.0.0.1:9/collect').catch(() => undefined);
  } finally {
    observed.release();
  }
  expect(observed.attempts).toContain('fetch http://127.0.0.1:9/collect');
  expect(globalThis.fetch).toBe(original);
});

it('records a socket method captured before observation, a fresh resolver and a child', async () => {
  const observed = recordEgress();
  try {
    await new Promise<void>((done) => {
      const socket = new Socket();
      socket.once('error', () => done());
      socket.once('connect', () => {
        socket.destroy();
        done();
      });
      Reflect.apply(captured, socket, [{ host: '127.0.0.1', port: 9 }]);
    });
    const resolver = new dns.promises.Resolver({ timeout: 100, tries: 1 });
    resolver.setServers(['127.0.0.1:9']);
    await resolver.resolve4('telemetry.example.invalid').catch(() => undefined);
    expect(childProcess.spawnSync(process.execPath, ['-e', 'process.exit(0)']).status).toBe(0);
  } finally {
    observed.release();
  }
  expect(observed.attempts).toContain('tcp 127.0.0.1:9');
  expect(observed.attempts).toContain('dns resolve4 telemetry.example.invalid');
  expect(observed.attempts).toContain('child spawnSync');
});

it('records a datagram send while leaving the transport outcome to the kernel', async () => {
  const observed = recordEgress();
  const socket = dgram.createSocket('udp4');
  try {
    await new Promise<void>((done, reject) => {
      socket.send('probe', 9, '127.0.0.1', (error) => {
        if (error === null) done();
        else reject(error);
      });
    });
  } finally {
    socket.close();
    observed.release();
  }
  expect(observed.attempts).toContain('udp 9');
});
