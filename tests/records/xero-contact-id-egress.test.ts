// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Xero contact id egress (#2643): setting and clearing a client's Xero ContactID opens no socket but the test database's own (AW-01 egress case 9's channel, shown live by a socket made on purpose); nothing calls Xero until its connection exists (#589).
//
// #2643: setting and clearing a client's Xero ContactID makes no network call.
// Nothing calls Xero until its connection exists (#589). Every client socket
// Node creates while the commands run is watched (AW-01 egress case 9's
// channel); the only one allowed is a connection to the test database itself,
// which the application's pool may open. The channel is shown live by a
// socket made on purpose. The store and handler modules hold no network
// primitive either: AW-01 egress case 10 scans every product module.

import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { createServer, connect as connectSocket, type Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { contactId, setXero } from './xero-contact-id-world.ts';

useClientsWorld();

/** Where each watched socket went, once it has connected: `host:port`. */
const destinations = async (sockets: readonly Socket[]): Promise<readonly string[]> =>
  await Promise.all(
    sockets.map(
      async (socket) =>
        await new Promise<string>((resolve) => {
          const named = (): void => resolve(`${socket.remoteAddress}:${socket.remotePort}`);
          if (socket.remotePort !== undefined) {
            named();
            return;
          }
          socket.once('connect', named);
          // A socket that never connected still went somewhere asked: name what it was given.
          socket.once('close', () => {
            resolve(`unconnected:${String(socket.remotePort)}`);
          });
        }),
    ),
  );

describe.skipIf(serverUrl === undefined)('a Xero contact id and the network', () => {
  it('setting and clearing a ContactID opens no socket but the database', async () => {
    const client = await freshClient('Offline Xero Clinic');
    const database = new URL(harness.world.db.appUrl);
    const sockets: Socket[] = [];
    const seen = (message: unknown): void => {
      sockets.push((message as { readonly socket: Socket }).socket);
    };
    subscribe('net.client.socket', seen);
    try {
      expect(outcome(await setXero(client.id, contactId()))).toEqual({ status: 200, code: 'ok' });
      expect(outcome(await setXero(client.id, null))).toEqual({ status: 200, code: 'ok' });
    } finally {
      unsubscribe('net.client.socket', seen);
    }
    for (const where of await destinations(sockets)) {
      expect(where.endsWith(`:${database.port}`), where).toBe(true);
    }

    // The channel is live: a socket made here is seen.
    const listener = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => {
      listener.listen(0, '127.0.0.1', resolve);
    });
    const address = listener.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const witnessed: Socket[] = [];
    const witness = (message: unknown): void => {
      witnessed.push((message as { readonly socket: Socket }).socket);
    };
    subscribe('net.client.socket', witness);
    try {
      const made = connectSocket(port, '127.0.0.1');
      await new Promise((resolve) => {
        made.once('close', resolve);
      });
    } finally {
      unsubscribe('net.client.socket', witness);
      listener.close();
    }
    expect(witnessed.length).toBeGreaterThan(0);
  });
});
