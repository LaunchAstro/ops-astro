// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 3: a fake Supabase Realtime for the browser's live tests. It is
// installed as the global WebSocket, so the real `@supabase/realtime-js`
// client talks Phoenix (vsn 2.0.0, JSON text frames) to it. A private join,
// and every `access_token` after it, is judged by `mayReceive`, which is the
// receive policy PR 1 installs (`ops_live_may_receive`): this API's issuer
// and audience, unexpired, the topic's business and the topic listed exactly.
// Like Realtime, a join is judged when it is made and when the token changes,
// not on each broadcast. Tokens are unsigned here: the API signs real ones.

/* eslint-disable max-classes-per-file -- the server, its socket and the socket bound to it */

import { vi } from 'vitest';

export interface LiveClaims {
  readonly iss: string;
  readonly aud: string;
  readonly exp: number;
  readonly ops_live: { readonly b: string; readonly t: readonly string[] };
}

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');

/** A token shaped as the API mints one, its claims readable, unsigned. */
export const tokenOf = (claims: LiveClaims): string =>
  `${b64('{"alg":"none"}')}.${b64(JSON.stringify(claims))}.`;

function claimsOf(token: unknown): LiveClaims | undefined {
  if (typeof token !== 'string') return undefined;
  try {
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}

/** `ops_live_may_receive(topic)` for these claims, at `now` (ms). */
export function mayReceive(token: unknown, topic: string, now: number): boolean {
  const claims = claimsOf(token);
  if (claims === undefined) return false;
  return (
    claims.iss === 'ops-astro-live' &&
    claims.aud === 'ops-live' &&
    typeof claims.exp === 'number' &&
    claims.exp > now / 1000 &&
    topic.split(':')[1] === claims.ops_live?.b &&
    (claims.ops_live?.t ?? []).includes(topic)
  );
}

type Frame = [string | null, string | null, string, string, Record<string, unknown>];

/** One tab's socket, as the server keeps it. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = 'arraybuffer';
  timeout = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  /** Each joined channel (`realtime:<topic>`) and the token it was judged with. */
  readonly channels: Map<string, { joinRef: string | null; token: unknown }> = new Map();
  readonly #server: FakeRealtime;

  constructor(server: FakeRealtime) {
    this.#server = server;
    setTimeout(() => {
      if (server.refusing) {
        this.readyState = 3;
        this.onerror?.({ type: 'error' });
        this.onclose?.({ code: 1006, reason: 'refused', wasClean: false });
        return;
      }
      this.readyState = 1;
      server.sockets.add(this);
      this.onopen?.();
    }, 0);
  }

  deliver(frame: Frame): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
  }

  send(data: string): void {
    const [joinRef, ref, topic, event, payload] = JSON.parse(data) as Frame;
    const reply = (status: string, response: Record<string, unknown> = {}): void =>
      this.deliver([joinRef, ref, topic, 'phx_reply', { status, response }]);
    if (event === 'heartbeat') reply('ok');
    else if (event === 'phx_join') this.#join(joinRef, topic, payload['access_token'], reply);
    else if (event === 'access_token') this.#reauth(joinRef, topic, payload['access_token']);
    else if (event === 'phx_leave') {
      this.channels.delete(topic);
      reply('ok');
    }
  }

  #join(
    joinRef: string | null,
    topic: string,
    token: unknown,
    reply: (s: string, r?: Record<string, unknown>) => void,
  ): void {
    const plain = topic.replace(/^realtime:/u, '');
    this.#server.joins.push({ topic: plain, token });
    if (!mayReceive(token, plain, Date.now())) {
      reply('error', {
        reason: `Unauthorized: You do not have permissions to read from this Channel topic: ${plain}`,
      });
      return;
    }
    this.channels.set(topic, { joinRef, token });
    reply('ok', {});
  }

  /** A new token: the join is judged again, and left when it no longer passes. */
  #reauth(joinRef: string | null, topic: string, token: unknown): void {
    const joined = this.channels.get(topic);
    if (joined === undefined) return;
    if (mayReceive(token, topic.replace(/^realtime:/u, ''), Date.now())) {
      joined.token = token;
      return;
    }
    this.channels.delete(topic);
    this.deliver([joinRef, null, topic, 'phx_close', {}]);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.#server.sockets.delete(this);
    this.onclose?.({ code, reason, wasClean: code === 1000 });
  }
}

/** The fake Realtime service: its sockets, the joins it judged, and the broadcasts a case sends. */
export class FakeRealtime {
  readonly sockets: Set<FakeSocket> = new Set();
  readonly joins: { readonly topic: string; readonly token: unknown }[] = [];
  /** While set, a socket fails to connect. */
  refusing = false;
  /** While set, broadcasts reach no one (a lost message on a connected socket). */
  dropping = false;

  /** Install as the global WebSocket; undone by `vi.unstubAllGlobals()`. */
  install(): this {
    vi.stubGlobal('WebSocket', socketsOf(this));
    return this;
  }

  /** One database broadcast on `topic`: every socket joined to it hears `{ r }`, as Realtime sends it. */
  broadcast(topic: string, event: string, r: string = crypto.randomUUID()): void {
    if (this.dropping) return;
    for (const socket of this.sockets) {
      const joined = socket.channels.get(`realtime:${topic}`);
      if (joined === undefined) continue;
      socket.deliver([
        null,
        null,
        `realtime:${topic}`,
        'broadcast',
        { type: 'broadcast', event, payload: { r, id: crypto.randomUUID() } },
      ]);
    }
  }

  /** Every socket dropped by the server (a network loss); the client reconnects and rejoins. */
  drop(): void {
    for (const socket of this.sockets) socket.close(1006, 'lost');
  }

  /** The topics `socket` holds now. */
  held(): string[] {
    return [...this.sockets].flatMap((socket) =>
      [...socket.channels.keys()].map((topic) => topic.replace(/^realtime:/u, '')),
    );
  }
}

/** The WebSocket class a page constructs: each socket one of `server`'s. */
function socketsOf(server: FakeRealtime): typeof FakeSocket {
  return class extends FakeSocket {
    constructor() {
      super(server);
    }
  };
}
