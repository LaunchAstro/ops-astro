// SPDX-License-Identifier: AGPL-3.0-only
//
// A page stand-in's live routes as a hosted deployment answers them (PR #3203
// review). The SSE stream carries no read domain (`clients`, `client:<id>`,
// `questionnaire:<id>`, ...): the hosted API answers a join naming one with a
// bare 404 (`apps/api/app.ts`, `streamTopics`), and the tab mints a Realtime
// token instead (`hosted-live.ts`), whose channels do carry them. A remote
// change is then a broadcast on the page's channel through the fake Realtime,
// paced as the browser paces it, never an SSE frame no real route sends.
// Without `realtime` the mint answers 404 too (no signing key): the page keeps
// its floor and opens no socket.

import { act } from 'react';
import { vi } from 'vitest';
import { PACE_MS } from '../../apps/web/src/data/live-signals.ts';
import { FakeRealtime } from './fake-realtime.ts';
import { hostedLive, HOSTED_TIMERS } from './hosted-live.ts';

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

const LIVE_ROUTE = /\/live(?:\/realtime)?$/u;

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

export interface HostedStandIn {
  readonly fetch: typeof globalThis.fetch;
  /** Let the tab's first mint join its channels (and its first re-read land). */
  joined(): Promise<void>;
  /** One committed change on `page`'s channel, and the pacing it waits out. */
  changed(page: string): Promise<void>;
}

/** `rest` answers the page's own reads; the live routes answer as a hosted deployment's. */
export function hostedStandIn(rest: Fetch, realtime?: FakeRealtime): HostedStandIn {
  const hosted = hostedLive({
    businessKey: 'alpha',
    businessId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    personId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  });
  hosted.off = realtime === undefined;
  const fetch: Fetch = async (url, init) => {
    const at = new URL(String(url), 'http://api.test');
    if (!LIVE_ROUTE.test(at.pathname)) return await rest(url, init);
    return await hosted.fetch(`${at.pathname}${at.search}`, init);
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    joined: async () => {
      await advance(1_000);
    },
    changed: async (page) => {
      realtime?.broadcast(hosted.channel(page), 'changed');
      await advance(PACE_MS);
    },
  };
}

/** A fake Realtime and the timers a hosted tab runs on, until the returned stop. */
export function realtimeOn(): { readonly fake: FakeRealtime; readonly stop: () => void } {
  vi.useFakeTimers(HOSTED_TIMERS);
  const fake = new FakeRealtime().install();
  return {
    fake,
    stop: () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}
