// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from 'vitest';
import { until } from './hosted-service-helpers.ts';

export async function refusedBroadcast(
  base: string,
  apikey: string,
  receiver: string,
  topic: string,
): Promise<void> {
  const url = new URL(base.replace('http:', 'ws:') + '/socket/websocket');
  url.searchParams.set('apikey', apikey);
  url.searchParams.set('vsn', '1.0.0');
  const socket = new WebSocket(url);
  try {
    await opened(socket);
    const replies: Record<string, unknown>[] = [];
    socket.addEventListener('message', (event) => {
      replies.push(JSON.parse(String(event.data)) as Record<string, unknown>);
    });
    const channel = `realtime:${topic}`;
    await joined(socket, channel, receiver, replies);
    socket.send(
      JSON.stringify({
        topic: channel,
        event: 'broadcast',
        ref: '2',
        payload: { type: 'broadcast', event: 'changed', payload: { probe: true } },
      }),
    );
    await until(() => replies.some((reply) => reply['ref'] === '2'));
    expect(
      replies.find((reply) => reply['ref'] === '2'),
      'receiver websocket broadcast must be unauthorized',
    ).toMatchObject({
      payload: { status: 'error', response: { error: 'unauthorized' } },
    });
  } finally {
    socket.close();
  }
}

async function opened(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener(
      'error',
      () => reject(new Error('real Realtime websocket did not open')),
      { once: true },
    );
  });
}

async function joined(
  socket: WebSocket,
  channel: string,
  receiver: string,
  replies: Record<string, unknown>[],
): Promise<void> {
  socket.send(
    JSON.stringify({
      topic: channel,
      event: 'phx_join',
      ref: '1',
      payload: {
        access_token: receiver,
        config: {
          private: true,
          broadcast: { ack: true, self: false },
          presence: { enabled: false },
          postgres_changes: [],
        },
      },
    }),
  );
  await until(() => replies.some((reply) => reply['ref'] === '1'));
  expect(replies.find((reply) => reply['ref'] === '1')).toMatchObject({
    payload: { status: 'ok' },
  });
}
