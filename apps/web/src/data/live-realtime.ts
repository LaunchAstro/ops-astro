// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277: the hosted transport for the tab's live hub (`live.ts`). A hosted
// deployment mounts no SSE stream; it mints a short-lived Realtime token
// (`POST live/realtime`, PR 2) naming the channel topics the API's own checks
// admit for the hub's page topics, and this module joins those private
// Supabase Realtime channels and turns each content-free signal into the
// frames the SSE stream sends: `invalidate`, `inbox` and `closed`.
//
// - A channel's `changed` tells the page topics it serves; `inbox` (the
//   person topic) tells them `inbox`; `joined` and `access` re-mint at once.
// - Told once per page topic, kind and commit (`r`), however many channels
//   carry it; at once, or when 3 seconds from the last telling end, never
//   dropping a pending kind (LB-D10, D32, D33).
// - Every rejoin, and every re-mint (each 240 s, sooner for a grant that ends
//   sooner), re-reads the pages it covers once (LB-D1). A re-mint leaves the
//   channels no longer listed, sets the token (Realtime judges every join
//   again), joins the new ones, and tells a page refused `closed`.
// - A refused or unreachable mint ends the stream as today's refusal does. A
//   mint answering 404 (no signing key: self-hosted, or rolled back), a socket
//   that never joins, or a join lost for 10 s ends it with `floor`: the hub
//   then re-reads on its 30-second floor, the header as hosted pages read it.
// The token lives in this session alone: never stored, logged or put in an
// address. Signals carry no content, so every re-read goes through the API.

import { RealtimeClient, type RealtimeChannel } from '@supabase/realtime-js';
import { mintedOf, Pacer, type Kind, type Mint, type Minted } from './live-signals.ts';

/** Open one stream naming `topics`, null when it is refused or unreachable, or `no-channel` where none is served. */
export type OpenTopics = (
  topics: readonly string[],
  signal: AbortSignal,
) => Promise<ReadableStream<Uint8Array> | null | 'no-channel'>;

/** What a hub reads through: the stream, and the live routes (`live/realtime`, the mint). */
export interface LiveClient {
  readonly openLive: OpenTopics;
  readonly live?: (path: string, init: RequestInit) => Promise<unknown>;
}

export const REMINT_MS = 240_000;
const SETTLE_MS = 10_000;
/** A re-mint lands this long before the token ends, and never sooner than `SOONEST_MS`. */
const LEAD_MS = 15_000;
const SOONEST_MS = 5_000;
const SEEN_MOST = 512;

const ENCODER = new TextEncoder();

const FRAME: Record<Kind | 'closed' | 'floor', string> = {
  changed: 'invalidate',
  inbox: 'inbox',
  closed: 'closed',
  floor: 'floor',
};

/** One stream's Realtime session: its client, channels, pacing and re-mints. */
class Session {
  readonly stream: ReadableStream<Uint8Array>;
  readonly #pages: readonly string[];
  readonly #mint: Mint;
  readonly #signal: AbortSignal;
  readonly #client: RealtimeClient;
  readonly #channels = new Map<string, RealtimeChannel>();
  readonly #subscribed = new Set<string>();
  readonly #lost = new Set<string>();
  readonly #owed = new Set<string>();
  readonly #closed = new Set<string>();
  readonly #answered = new Set<string>();
  readonly #seen = new Set<string>();
  readonly #pacer = new Pacer((page, kind) => this.#write(kind, page));
  #serves: ReadonlyMap<string, readonly string[]> = new Map();
  #token: string;
  #first: ((joined: boolean) => void) | undefined;
  #settle: ReturnType<typeof setTimeout> | undefined;
  #lostFor: ReturnType<typeof setTimeout> | undefined;
  #next: ReturnType<typeof setTimeout> | undefined;
  #minting: Promise<void> | undefined;
  #again: 'scheduled' | 'prompted' | undefined;
  #ended = false;
  #out: ReadableStreamDefaultController<Uint8Array> | undefined;

  constructor(pages: readonly string[], minted: Minted, mint: Mint, signal: AbortSignal) {
    this.#pages = pages;
    this.#mint = mint;
    this.#signal = signal;
    this.#token = minted.token;
    this.#client = new RealtimeClient(minted.url, {
      params: { apikey: minted.apiKey },
      accessToken: async () => await Promise.resolve(this.#token),
    });
    this.stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#out = controller;
      },
      cancel: () => this.#teardown(),
    });
    signal.addEventListener('abort', () => this.#teardown());
  }

  /** Join the first mint's channels: true once any joined, false if none did within 10 s. */
  async begin(minted: Minted): Promise<boolean> {
    const joined = new Promise<boolean>((resolve) => {
      this.#first = resolve;
    });
    this.#settle = setTimeout(() => this.#settled(), SETTLE_MS);
    await this.#client.setAuth(this.#token).catch(() => {});
    this.#apply(minted);
    if (!(await joined)) {
      this.#teardown();
      return false;
    }
    for (const page of this.#pages) if (!this.#closed.has(page)) this.#pacer.add(page, 'changed');
    return true;
  }

  /** Every channel has answered its first join, or 10 s passed. */
  #settled(): void {
    clearTimeout(this.#settle);
    this.#settle = undefined;
    const first = this.#first;
    this.#first = undefined;
    first?.(this.#subscribed.size > 0);
  }

  #write(name: keyof typeof FRAME, page: string): void {
    if (this.#ended) return;
    this.#out?.enqueue(ENCODER.encode(`event: ${FRAME[name]}\ndata: ${page}\n\n`));
  }

  /** A mint's answer applied: channels left and joined, the token set, refused pages closed. */
  #apply(minted: Minted): void {
    this.#token = minted.token;
    for (const [topic, channel] of this.#channels) {
      if (minted.serves.has(topic)) continue;
      this.#channels.delete(topic);
      this.#subscribed.delete(topic);
      this.#lost.delete(topic);
      void this.#client.removeChannel(channel).catch(() => 'error');
    }
    this.#serves = minted.serves;
    void this.#client.setAuth(minted.token).catch(() => {});
    for (const topic of minted.serves.keys()) if (!this.#channels.has(topic)) this.#join(topic);
    for (const page of minted.refused) this.#close(page);
    this.#recovered();
    clearTimeout(this.#next);
    const ends = minted.exp * 1000 - Date.now() - LEAD_MS;
    this.#next = setTimeout(
      () => this.#remint(true),
      Math.min(REMINT_MS, Math.max(SOONEST_MS, ends)),
    );
  }

  #close(page: string): void {
    if (this.#closed.has(page)) return;
    this.#closed.add(page);
    this.#write('closed', page);
  }

  #join(topic: string): void {
    const channel = this.#client.channel(topic, {
      config: { private: true, broadcast: { ack: false, self: false } },
    });
    channel.on('broadcast', { event: '*' }, (message: { event?: unknown; payload?: unknown }) => {
      this.#heard(topic, message);
    });
    this.#channels.set(topic, channel);
    channel.subscribe((status) => this.#status(topic, status));
  }

  #status(topic: string, status: string): void {
    if (this.#ended || !this.#channels.has(topic)) return;
    if (status === 'SUBSCRIBED') {
      // Each join after the first mint's, a rejoin or a newly listed topic, re-reads its pages.
      this.#subscribed.add(topic);
      this.#lost.delete(topic);
      if (this.#first === undefined) {
        for (const page of this.#serves.get(topic) ?? []) this.#owed.add(page);
      }
      this.#recovered();
    } else if (this.#subscribed.delete(topic)) {
      this.#lost.add(topic);
      this.#lostFor ??= setTimeout(() => this.#end(true), SETTLE_MS);
    }
    if (this.#first === undefined) return;
    this.#answered.add(topic);
    if (this.#answered.size >= this.#channels.size) this.#settled();
  }

  /** Every lost channel joined again: its pages re-read once. */
  #recovered(): void {
    if (this.#lost.size > 0 || this.#first !== undefined) return;
    clearTimeout(this.#lostFor);
    this.#lostFor = undefined;
    for (const page of this.#owed) if (!this.#closed.has(page)) this.#pacer.add(page, 'changed');
    this.#owed.clear();
  }

  #heard(topic: string, message: { event?: unknown; payload?: unknown }): void {
    const { event, payload } = message;
    if (event === 'joined' || event === 'access') {
      this.#remint(false);
      return;
    }
    if (event !== 'changed' && event !== 'inbox') return;
    const r = (payload as { r?: unknown } | null | undefined)?.r;
    for (const page of this.#serves.get(topic) ?? []) {
      if (this.#closed.has(page)) continue;
      if (typeof r === 'string' && r.length <= 64) {
        const key = `${page} ${event} ${r}`;
        if (this.#seen.has(key)) continue;
        if (this.#seen.size >= SEEN_MOST) this.#seen.clear();
        this.#seen.add(key);
      }
      this.#pacer.add(page, event);
    }
  }

  /** Mint again now: one at a time, and once more after it if asked meanwhile. */
  #remint(scheduled: boolean): void {
    if (this.#minting !== undefined) {
      // Queued; a scheduled one keeps its re-read of every page.
      this.#again = this.#again === 'scheduled' || scheduled ? 'scheduled' : 'prompted';
      return;
    }
    this.#minting = this.#reminted(scheduled).finally(() => {
      this.#minting = undefined;
      const again = this.#again;
      this.#again = undefined;
      if (again !== undefined) this.#remint(again === 'scheduled');
    });
  }

  async #reminted(scheduled: boolean): Promise<void> {
    const answer = await this.#mint(this.#pages, this.#signal).catch(() => null);
    if (this.#ended) return;
    if (answer === 'no-channel') return this.#end(true);
    const minted = mintedOf(answer);
    if (minted === undefined) return this.#end(false);
    this.#apply(minted);
    // The scheduled re-mint re-reads every page, catching a signal lost on a connected socket.
    if (scheduled)
      for (const page of this.#pages) if (!this.#closed.has(page)) this.#pacer.add(page, 'changed');
  }

  /** The stream ends; `floor` asks the hub for its floor, not "Reconnecting". */
  #end(floor: boolean): void {
    if (this.#ended) return;
    if (floor) this.#write('floor', '');
    this.#out?.close();
    this.#teardown();
  }

  #teardown(): void {
    this.#ended = true;
    this.#settled();
    clearTimeout(this.#next);
    clearTimeout(this.#lostFor);
    this.#pacer.stop();
    void this.#client.removeAllChannels().catch(() => []);
    void this.#client.disconnect().catch(() => 'timeout');
  }
}

/** The hub's transport over Realtime, minting with `mint`. */
function realtimeTopics(mint: Mint): OpenTopics {
  return async (topics, signal) => {
    const answer = await mint(topics, signal).catch(() => null);
    if (answer === 'no-channel' || signal.aborted) return 'no-channel';
    const minted = mintedOf(answer);
    if (minted === undefined) return null;
    const session = new Session(topics, minted, mint, signal);
    return (await session.begin(minted)) ? session.stream : 'no-channel';
  };
}

/** The stream, and once it answers `no-channel` (a hosted deployment), Realtime. */
export function eitherOf(client: LiveClient): OpenTopics {
  const { live } = client;
  if (live === undefined) return async (topics, signal) => await client.openLive(topics, signal);
  const hosted = realtimeTopics(
    async (topics, signal) =>
      await live.call(client, 'realtime', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topics }),
        signal,
      }),
  );
  let streamed = true;
  return async (topics, signal) => {
    const body = streamed ? await client.openLive(topics, signal) : 'no-channel';
    if (body !== 'no-channel') return body;
    streamed = false;
    return await hosted(topics, signal);
  };
}
