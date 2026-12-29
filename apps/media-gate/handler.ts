// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate's whole HTTP boundary (#4003): the one hosted process that
// holds the media store's key, asked by the API and by the scanner, each with
// a secret of its own.
//
// The secret is judged before the body is read. Both secrets are compared
// every time, by digest and in constant time, so an answer's time tells
// nothing of either. One deadline covers the request from its arrival: the
// gate's clock starts there and the caller's budget is added to it.
//
// A read the API asks for is tied to the bytes a scan saw. The gate asks the
// store for the object's tag now and signs only if it is the one named;
// another object under the key, or none, answers `changed` and no link. What
// is left is a swap within the life of a link already signed.
//
// Nothing is logged, and no answer carries a request's words, a store's or an
// error's: a reply is custody's checked message, or one of two fixed ones.

import { createHash, timingSafeEqual } from 'node:crypto';
import { objectReply, type ObjectSender } from '../../packages/core-custody/src/media-gate.ts';
import { bytesOf } from './bounded.ts';
import {
  gateAsk,
  GATE_REFUSED,
  GATE_UNAVAILABLE,
  MOST_REQUEST_BYTES,
  type Caller,
  type GateAsk,
  type Reply,
} from './protocol.ts';
import { STORE_REF, type GateSettings } from './settings.ts';

export interface MediaGateOptions {
  readonly settings: GateSettings;
  readonly send: ObjectSender;
  readonly now?: () => number;
  /** How long a request's body may take to arrive. */
  readonly bodyMs?: number;
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
const respond = (body: Reply, status: number): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });

/** Which caller a request's secret names, or undefined: both are compared, whatever the first says. */
function callerCheck({ apiSecret, scannerSecret }: GateSettings) {
  const api = digest(`Bearer ${apiSecret}`);
  const scanner = digest(`Bearer ${scannerSecret}`);
  return (request: Request): Caller | undefined => {
    const given = digest(request.headers.get('authorization') ?? '');
    const isApi = timingSafeEqual(given, api);
    const isScanner = timingSafeEqual(given, scanner);
    if (isApi) return 'api';
    return isScanner ? 'scanner' : undefined;
  };
}

/** The request's body as parsed JSON, or undefined when it is none within its size and time. */
async function bodyOf(request: Request, bodyMs: number): Promise<unknown> {
  const bytes = await bytesOf(request.body, MOST_REQUEST_BYTES, AbortSignal.timeout(bodyMs));
  if (bytes === 'too_large') return undefined;
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}

/** Custody's calls with the gate's one key pair and its one origin. */
function storeCalls({ settings, send, now = Date.now }: MediaGateOptions) {
  const credentials = new Map([[STORE_REF, settings.credential]]);
  const destinations = new Map([
    [STORE_REF, { key: STORE_REF, origin: settings.origin, post: false as const }],
  ]);
  const call = async (op: string, operands: Reply, deadlineAt: number): Promise<Reply> =>
    await objectReply(
      { ...operands, type: 'object', id: op, credentialRef: STORE_REF, op, deadlineAt },
      credentials,
      destinations,
      send,
      now,
    );
  return async ({ op, operands, tag }: GateAsk, deadlineAt: number): Promise<Reply> => {
    if (tag === undefined) return await call(op, operands, deadlineAt);
    const head = await call('head', { key: operands['key'] }, deadlineAt);
    if (head['type'] !== 'object_answer') return head;
    if ((head['answer'] as Reply)['tag'] !== tag)
      return { type: 'object_answer', answer: { changed: true } };
    return await call(op, operands, deadlineAt);
  };
}

export function createMediaGateHandler(
  options: MediaGateOptions,
): (request: Request) => Promise<Response> {
  const { settings, now = Date.now, bodyMs = 5_000 } = options;
  const callerOf = callerCheck(settings);
  const answered = storeCalls(options);
  return async (request) => {
    const arrivedAt = now();
    if (request.method !== 'POST') return respond(GATE_REFUSED, 405);
    const caller = callerOf(request);
    if (caller === undefined) return respond(GATE_REFUSED, 401);
    let body: unknown;
    try {
      body = await bodyOf(request, bodyMs);
    } catch {
      return respond(GATE_REFUSED, 400);
    }
    if (body === undefined) return respond(GATE_REFUSED, 413);
    const ask = gateAsk(body, caller);
    if (ask === 'forbidden') return respond(GATE_REFUSED, 403);
    if (ask === 'malformed') return respond(GATE_REFUSED, 400);
    try {
      const reply = await answered(ask, arrivedAt + ask.budgetMs);
      return respond(reply, reply['type'] === 'refused' ? 400 : 200);
    } catch {
      return respond(GATE_UNAVAILABLE, 503);
    }
  };
}
