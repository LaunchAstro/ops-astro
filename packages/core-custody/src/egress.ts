// SPDX-License-Identifier: AGPL-3.0-only
//
// The one place a model call leaves the machine (AW-01, standing gate 9).
//
// It runs inside custody's process only. A request names a destination key
// and a path; the origin comes from custody's own list, never from the
// caller. No redirect is followed, to a listed host or any other. Every answer
// is bounded by a timeout and a byte limit counted off the stream, and the
// read stops at the limit rather than after it. A caller may take each chunk
// of a successful answer as it is read, within that limit (`OnChunk`).
//
// A listed name is resolved once, before any socket exists, and the call is
// refused when any address is a metadata, link-local or unspecified one. The
// socket then takes exactly the addresses that were checked, so a second
// lookup answering differently (DNS rebinding) is never asked.
//
// A gated send (`SendGate`) has a deadline: it opens a socket of its own,
// writes nothing until that socket is connected, and writes the request then
// only if its clock is before the deadline; at or past it, the socket goes and
// the answer is `lapsed`. A write not on the socket by the deadline is cut the
// same way, so the provider never holds the whole request after it. A call
// whose time is capped at its deadline and runs out before the connect lapses.

import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { researchExtras } from './research-destination.ts';
import { presented, type StoredCredential } from './credentials.ts';
import { answerOf, type OnChunk, type Outbound } from './egress-answer.ts';
import {
  checkedAddresses,
  forbiddenAddress,
  literalOf,
  pinnedTo,
  resolveBySystem,
  type Resolve,
} from './egress-lookup.ts';
import { pathAllowed, type Extras, type Method } from './egress-routes.ts';

export type { OnChunk, Outbound, OutboundFault } from './egress-answer.ts';
export type { Resolve } from './egress-lookup.ts';

/** A listed origin, with any fixed headers and non-POST routes of its own (AW-13). */
export interface Destination extends Extras {
  readonly key: string;
  readonly origin: string;
}

export type DestinationRefusal = 'DESTINATION_MALFORMED' | 'DESTINATION_FORBIDDEN';

/** Link-local and cloud metadata hosts: never a destination, whoever lists them. */
const FORBIDDEN_HOST = [
  /^169\.254\./u,
  /^\[?fe80:/iu,
  /^\[?fd00:ec2::254\]?$/iu,
  /^metadata(\.google\.internal)?$/iu,
  /^0\.0\.0\.0$/u,
];

/** Custody's destination list, refused whole on any entry that is not a bare http(s) origin. */
export function parseDestinations(
  entries: unknown,
):
  | { readonly ok: true; readonly destinations: ReadonlyMap<string, Destination> }
  | { readonly ok: false; readonly code: DestinationRefusal; readonly at: number } {
  if (!Array.isArray(entries)) return { ok: false, code: 'DESTINATION_MALFORMED', at: -1 };
  const destinations = new Map<string, Destination>();
  for (const [at, entry] of entries.entries()) {
    const shape = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<
      string,
      unknown
    >;
    const { key, origin } = shape;
    if (typeof key !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/u.test(key) || destinations.has(key)) {
      return { ok: false, code: 'DESTINATION_MALFORMED', at };
    }
    let url: URL;
    try {
      url = new URL(String(origin));
    } catch {
      return { ok: false, code: 'DESTINATION_MALFORMED', at };
    }
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== '' ||
      url.origin !== origin
    ) {
      return { ok: false, code: 'DESTINATION_MALFORMED', at };
    }
    const literal = literalOf(url.hostname);
    if (
      FORBIDDEN_HOST.some((pattern) => pattern.test(url.hostname)) ||
      (literal !== undefined && forbiddenAddress(literal))
    ) {
      return { ok: false, code: 'DESTINATION_FORBIDDEN', at };
    }
    const extras = researchExtras(shape);
    if (extras === undefined) return { ok: false, code: 'DESTINATION_MALFORMED', at };
    destinations.set(key, { key, origin: url.origin, ...extras });
  }
  return { ok: true, destinations };
}

/**
 * A send that must be written by `deadlineAt` (milliseconds, `now`'s clock):
 * past it, nothing is written (live chat route B's send deadline).
 */
export interface SendGate {
  readonly deadlineAt: number;
  /** Once the request is written to the socket; never for a send answered `lapsed`. */
  readonly onWritten?: () => void;
  readonly now?: () => number;
}

export interface OutboundRequest {
  readonly destination: string;
  readonly path: string;
  readonly method: Method;
  readonly body: string;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

/** Time left before the gate's deadline on its own clock; none at the deadline itself. */
const left = (gate: SendGate): number => gate.deadlineAt - (gate.now ?? Date.now)();

const LAPSED: Outbound = { ok: false, fault: 'lapsed', status: null };

/** One request and its bounded answer; a gated one written only once connected, and by its deadline. */
async function exchange(
  url: URL,
  options: RequestOptions,
  body: string,
  limit: number,
  onChunk?: OnChunk,
  gate?: SendGate,
  unconnected: 'lapsed' | 'timeout' = 'timeout',
): Promise<Outbound> {
  const signal = options.signal;
  return await new Promise<Outbound>((settle) => {
    let connected = false;
    // Before a gated socket connects nothing is written: a time capped at its
    // deadline running out there is `unconnected`, a lapse.
    const failed = (status: number | null): Outbound =>
      signal?.aborted === true
        ? { ok: false, fault: connected ? 'timeout' : unconnected, status }
        : { ok: false, fault: 'network', status };
    // A gated send never takes a pooled socket: one already connected would write at once.
    const opened = gate === undefined ? options : { ...options, agent: false };
    const outgoing = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, opened);
    outgoing.on('response', (response) => {
      void answerOf(response, limit, failed, onChunk).then(settle);
    });
    outgoing.on('error', () => {
      settle(failed(null));
    });
    if (gate === undefined) {
      outgoing.end(body);
      return;
    }
    outgoing.once('socket', (socket) => {
      socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
        connected = true;
        const cut = (): void => {
          settle(LAPSED);
          outgoing.destroy();
        };
        if (left(gate) <= 0) return cut();
        const timer = setTimeout(cut, left(gate));
        outgoing.end(body, () => {
          clearTimeout(timer);
          // A cut or failed write's callback still runs, with no error, once the request is destroyed.
          if (!outgoing.destroyed) gate.onWritten?.();
        });
      });
    });
  });
}

/**
 * Send one request to a listed destination with the credential header and
 * the destination's fixed headers custody adds. The caller never supplies the
 * origin, a header, or a method the destination does not route.
 */
export async function send(
  destinations: ReadonlyMap<string, Destination>,
  request: OutboundRequest,
  credential: Pick<StoredCredential, 'header' | 'scheme' | 'value'> | null,
  resolve: Resolve = resolveBySystem,
  onChunk?: OnChunk,
  gate?: SendGate,
): Promise<Outbound> {
  const destination = destinations.get(request.destination);
  if (destination === undefined) return { ok: false, fault: 'unlisted', status: null };
  if (!pathAllowed(destination, request.method, request.path)) {
    return { ok: false, fault: 'bad_path', status: null };
  }
  const url = new URL(request.path, destination.origin);
  if (url.origin !== destination.origin) return { ok: false, fault: 'bad_path', status: null };
  // One deadline for the whole call, the lookup included.
  const unconnected = gate !== undefined && request.timeoutMs >= left(gate) ? 'lapsed' : 'timeout';
  const signal = AbortSignal.timeout(request.timeoutMs);
  const addresses = await checkedAddresses(url, resolve, signal);
  if (addresses === 'timeout') return { ok: false, fault: unconnected, status: null };
  if (addresses.length === 0) return { ok: false, fault: 'forbidden', status: null };
  if (gate !== undefined && left(gate) <= 0) return LAPSED;
  // The destination's fixed headers first; their names never overlap these.
  const headers: Record<string, string> = {
    ...destination.headers,
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(request.body)),
  };
  if (credential !== null && credential.scheme !== 'none' && credential.scheme !== 'sigv4') {
    headers[credential.header] = presented(credential);
  }
  return await exchange(
    url,
    {
      method: request.method,
      headers,
      lookup: pinnedTo(addresses),
      signal,
    },
    request.body,
    request.maxResponseBytes,
    onChunk,
    gate,
    unconnected,
  );
}
