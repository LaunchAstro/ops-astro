// SPDX-License-Identifier: AGPL-3.0-only
// #1277. Control only the channel callbacks and the synthetic API. Count the
// requests reaching that API separately from the revisions each reader sees.

import { afterEach, beforeEach, expect, vi } from 'vitest';
import { hubOf, type LiveHub } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { tokenOf } from '../support/fake-realtime.ts';
import { HOSTED_TIMERS, hostedLive, type HostedLive } from '../support/hosted-live.ts';

const businessId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const person = '11111111-1111-4111-8111-111111111111';
const taskId = '33333333-3333-4333-8333-333333333333';
export const taskTopic = `task:${taskId}`;
export const personTopic = `person:${person}`;
const statusOf = new Map<string, (status: string) => void>();
type Signal = { event: string; payload: { r: string } };
const sendTo = new Map<string, (message: Signal) => void>();

vi.mock('@supabase/realtime-js', () => ({
  RealtimeClient: class {
    setAuth() {
      return Promise.resolve();
    }

    channel(topic: string) {
      return {
        topic,
        on(_type: string, _options: unknown, send: (message: Signal) => void) {
          sendTo.set(topic, send);
        },
        subscribe(tell: (status: string) => void) {
          statusOf.set(topic, tell);
        },
      };
    }

    removeChannel(channel: { topic: string }) {
      statusOf.delete(channel.topic);
      sendTo.delete(channel.topic);
      return Promise.resolve('ok');
    }

    removeAllChannels() {
      statusOf.clear();
      sendTo.clear();
      return Promise.resolve([]);
    }

    disconnect() {
      return Promise.resolve();
    }
  },
}));

const stops: (() => void)[] = [];
let unexpected = 0;

export async function at(ms: number) {
  await vi.advanceTimersByTimeAsync(ms - Date.now());
}

beforeEach(() => {
  vi.useFakeTimers(HOSTED_TIMERS);
  vi.setSystemTime(0);
  vi.stubGlobal('WebSocket', vi.fn());
  vi.stubGlobal('fetch', () => {
    unexpected += 1;
    throw new Error('Unexpected global fetch');
  });
  unexpected = 0;
});

afterEach(async () => {
  try {
    for (const stop of stops.splice(0)) stop();
    await at(Date.now());
    expect(unexpected, 'requests outside the live and read routes').toBe(0);
    expect(statusOf.size).toBe(0);
    expect(sendTo.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

interface Row {
  current: number | null;
  shown: number | 'refused' | 'unavailable';
  reads: number[];
}

function answer(row: Row) {
  row.reads.push(Date.now());
  if (row.current === null) {
    return Response.json(
      { refused: true, code: 'NOT_FOUND', names: [], fixes: ['Check the task.'] },
      { status: 404 },
    );
  }
  return Response.json({ revision: row.current });
}

function routes(board: Row, task: Row) {
  return hostedLive({
    businessKey: 'alpha',
    businessId,
    personId: person,
    rest: (url, init) => {
      if (init?.method === 'POST' && !String(init.body).includes('"operationId"')) {
        if (url === '/api/b/alpha/chat/conversations') return answer(board);
        if (url === '/api/b/alpha/task/read') return answer(task);
      }
      unexpected += 1;
      throw new Error('Unexpected request');
    },
  });
}

// The first grant can expire sooner than the usual five minutes.
function withExpiry(hosted: HostedLive, exp: number): typeof fetch {
  return async (url, init) => {
    const response = await hosted.fetch(url, init);
    if (!String(url).endsWith('/live/realtime') || hosted.mints.length !== 1) return response;
    const body = (await response.json()) as { topics: Record<string, string[]> };
    const token = tokenOf({
      iss: 'ops-astro-live',
      aud: 'ops-live',
      exp,
      ops_live: { b: businessId, t: [...new Set(Object.values(body.topics).flat())] },
    });
    return Response.json({ ...body, exp, token });
  };
}

function register(client: OperationsClient, topic: string, row: Row) {
  const board = topic === 'board';
  const read = async () => {
    const result = await client.read<{ revision: number }>(
      board ? 'chat.conversations' : 'task.read',
      board ? {} : { recordId: taskId },
    );
    if ('value' in result) row.shown = result.value.revision;
    else row.shown = 'refused' in result ? 'refused' : 'unavailable';
  };
  const stop = hubOf(client).follow(topic, () => void read());
  stops.push(stop);
  return stop;
}

export function optOut(hub: LiveHub) {
  const explicit = vi.fn();
  stops.push(hub.follow(taskTopic, explicit, { floor: false }));
  return explicit;
}

export async function tab(firstExpiry?: number) {
  const board: Row = { current: 1, shown: 0, reads: [] };
  const task: Row = { current: 1, shown: 0, reads: [] };
  const hosted = routes(board, task);
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: firstExpiry === undefined ? hosted.fetch : withExpiry(hosted, firstExpiry),
  });
  register(client, 'board', board);
  const stopTask = register(client, taskTopic, task);
  await at(0);
  expect(hosted.mints).toEqual([['board', taskTopic]]);
  const status = (topic: string, value = 'SUBSCRIBED') => {
    const tell = statusOf.get(hosted.channel(topic));
    if (!tell) throw new Error('Missing subscription');
    tell(value);
  };
  const signal = (topic: string, event: string) => {
    const send = sendTo.get(hosted.channel(topic));
    if (!send) throw new Error('Missing channel');
    send({ event, payload: { r: String(Date.now()) } });
  };
  const held = (topic: string) => statusOf.has(hosted.channel(topic));
  return { board, task, hosted, hub: hubOf(client), status, signal, held, stopTask };
}

export async function connected(firstExpiry?: number) {
  const page = await tab(firstExpiry);
  for (const topic of ['board', personTopic, 'settings', taskTopic]) page.status(topic);
  await at(1);
  expect(page.board.shown).toBe(1);
  expect(page.task.shown).toBe(1);
  page.task.current = 2;
  return page;
}
