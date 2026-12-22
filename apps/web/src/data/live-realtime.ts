// SPDX-License-Identifier: AGPL-3.0-only
// #1277. The token stays in the session. Deduplicate content-free signals per
// page, kind and commit. Pacer keeps every pending kind (LB-D10, D32, D33).

import { RealtimeClient, type RealtimeChannel } from '@supabase/realtime-js';
import { mintedOf, Pacer, type Kind, type Mint, type Minted } from './live-signals.ts';

/** Local to the tab. An empty set means every required channel joined. */
type OnGaps = (pages: ReadonlySet<string>) => void;

export type OpenTopics = (
  topics: readonly string[],
  signal: AbortSignal,
  onGaps?: OnGaps,
) => Promise<ReadableStream<Uint8Array> | null | 'no-channel'>;

export interface LiveClient {
  readonly openLive: OpenTopics;
  readonly live?: (path: string, init: RequestInit) => Promise<unknown>;
}

export const REMINT_MS = 240_000;
const SETTLE_MS = 10_000;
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

class Session {
  readonly stream: ReadableStream<Uint8Array>;
  readonly #pages: readonly string[];
  readonly #mint: Mint;
  readonly #signal: AbortSignal;
  readonly #client: RealtimeClient;
  readonly #channels = new Map<string, { readonly channel: RealtimeChannel }>();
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
  #onGaps: OnGaps | undefined;
  #next: { due: number; timer: ReturnType<typeof setTimeout> } | undefined;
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
  async begin(minted: Minted, onGaps?: OnGaps): Promise<boolean> {
    const joined = new Promise<boolean>((resolve) => {
      this.#first = resolve;
    });
    this.#settle = setTimeout(() => this.#settled(), SETTLE_MS);
    await this.#client.setAuth(this.#token).catch(() => {});
    if (this.#ended) return false;
    this.#apply(minted);
    if (!(await joined) || this.#signal.aborted) {
      this.#teardown();
      return false;
    }
    // A renewal can end a partially joined stream. Let the hub read its close or floor
    // without restarting gap tracking or scheduling reads after teardown.
    if (this.#ended) return true;
    this.#onGaps = onGaps;
    this.#recovered();
    this.#reread();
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
    if (this.#ended || this.#closed.has(page)) return;
    if (name === 'closed') this.#closed.add(page);
    this.#out?.enqueue(ENCODER.encode(`event: ${FRAME[name]}\ndata: ${page}\n\n`));
  }

  #apply(minted: Minted): void {
    this.#token = minted.token;
    for (const topic of this.#serves.keys()) {
      if (minted.serves.has(topic)) continue;
      const old = this.#channels.get(topic);
      this.#channels.delete(topic);
      this.#answered.delete(topic);
      this.#subscribed.delete(topic);
      this.#lost.delete(topic);
      if (old) void this.#client.removeChannel(old.channel).catch(() => 'error');
    }
    this.#serves = minted.serves;
    void this.#client.setAuth(minted.token).catch(() => {});
    for (const page of minted.refused) this.#write('closed', page);
    for (const [topic, pages] of minted.serves) {
      if (this.#channels.has(topic) || pages.every((page) => this.#closed.has(page))) continue;
      this.#join(topic);
    }
    this.#recovered();
    const now = Date.now();
    const ends = minted.exp * 1000 - now - LEAD_MS;
    const delay = Math.min(REMINT_MS, Math.max(SOONEST_MS, ends));
    // A prompted grant may shorten the scheduled catch-up, never postpone it.
    if (this.#next !== undefined && this.#next.due <= now + delay) return;
    clearTimeout(this.#next?.timer);
    this.#next = { due: now + delay, timer: setTimeout(() => this.#remint(true), delay) };
  }

  #join(topic: string): void {
    const channel = this.#client.channel(topic, {
      config: { private: true, broadcast: { ack: false, self: false } },
    });
    const registration = { channel };
    this.#answered.delete(topic);
    this.#channels.set(topic, registration);
    const current = () => !this.#ended && this.#channels.get(topic) === registration;
    channel.on('broadcast', { event: '*' }, (message: { event?: unknown; payload?: unknown }) => {
      if (current()) this.#heard(topic, message);
    });
    channel.subscribe((status) => {
      if (current()) this.#status(topic, status);
    });
  }

  #status(topic: string, status: string): void {
    // The SDK drops a closed channel. A transient error can rejoin on the same registration.
    if (status === 'CLOSED') this.#channels.delete(topic);
    if (status === 'SUBSCRIBED') {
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
    if (this.#answered.size >= this.#serves.size) this.#settled();
  }

  /** A shared channel joining does not cover a missing page-specific channel. */
  #recovered(): void {
    if (this.#first !== undefined) return;
    const gaps = new Set<string>();
    for (const [topic, pages] of this.#serves) {
      if (this.#subscribed.has(topic) || this.#lost.has(topic)) continue;
      for (const page of pages) if (!this.#closed.has(page)) gaps.add(page);
    }
    this.#onGaps?.(gaps);
    // A previously joined channel has its own ten-second grace period.
    if (this.#lost.size > 0) return;
    clearTimeout(this.#lostFor);
    this.#lostFor = undefined;
    this.#reread(this.#owed);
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

  #remint(scheduled: boolean): void {
    if (this.#minting !== undefined) {
      // Queued; a scheduled one keeps its re-read of every page.
      this.#again = this.#again === 'scheduled' || scheduled ? 'scheduled' : 'prompted';
      return;
    }
    if (scheduled) this.#next = undefined;
    this.#minting = this.#reminted(scheduled).finally(() => {
      this.#minting = undefined;
      const again = this.#again;
      this.#again = undefined;
      if (!this.#ended && again !== undefined) this.#remint(again === 'scheduled');
    });
  }

  async #reminted(scheduled: boolean): Promise<void> {
    const answer = await this.#mint(this.#pages, this.#signal).catch(() => null);
    if (this.#ended) return;
    if (answer === 'no-channel') return this.#end(true);
    const minted = mintedOf(answer);
    if (minted === undefined) return this.#end(false);
    this.#apply(minted);
    if (scheduled) this.#reread();
  }

  #reread(pages: Iterable<string> = this.#pages): void {
    // The board list also requests stale histories. Start any paired room reads
    // first so the list can use their answers or join them while pending.
    const batch = new Set(pages);
    if (batch.has('board') && [...batch].some((page) => page.startsWith('conversation:'))) {
      batch.delete('board');
      batch.add('board');
    }
    for (const page of batch) if (!this.#closed.has(page)) this.#pacer.add(page, 'changed');
  }

  #end(floor: boolean): void {
    if (this.#ended) return;
    if (floor) this.#write('floor', '');
    this.#out?.close();
    this.#teardown();
  }

  #teardown(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#settled();
    clearTimeout(this.#next?.timer);
    clearTimeout(this.#lostFor);
    this.#pacer.stop();
    void this.#client.removeAllChannels().catch(() => []);
    void this.#client.disconnect().catch(() => 'timeout');
  }
}

/** Switch to hosted Realtime once the server reports no stream. */
export function eitherOf(client: LiveClient): OpenTopics {
  const { live } = client;
  if (live === undefined) return async (topics, signal) => await client.openLive(topics, signal);
  const mint: Mint = async (topics, signal) =>
    await live.call(client, 'realtime', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topics }),
      signal,
    });
  let streamed = true;
  return async (topics, signal, onGaps) => {
    const body = streamed ? await client.openLive(topics, signal) : 'no-channel';
    if (body !== 'no-channel') return body;
    streamed = false;
    const answer = await mint(topics, signal).catch(() => null);
    if (answer === 'no-channel' || signal.aborted) return 'no-channel';
    const minted = mintedOf(answer);
    if (minted === undefined) return null;
    const session = new Session(topics, minted, mint, signal);
    return (await session.begin(minted, onGaps)) ? session.stream : 'no-channel';
  };
}
