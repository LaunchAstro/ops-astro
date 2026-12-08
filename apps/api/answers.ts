// SPDX-License-Identifier: AGPL-3.0-only
//
// The API's own answers beside the operations' refusals: the one way out for
// a refusal, the outage answer, the words the door sends, the context keys the
// detector reads and the bounded body read. Moved out of app.ts whole, so the
// session routes (`sign-in-routes.ts`) answer exactly as the door does.

import type { Context } from 'hono';
import { statusOf } from '../../packages/core-records/src/index.ts';
import { refuseCommand } from '../../packages/core-commands/src/index.ts';
import type { CommandRefusal } from '../../packages/core-commands/src/index.ts';
import { canonicalPayload } from '../../packages/core-digest/src/index.ts';
import { CROSS_SITE_FIXES, MISMATCH_FIXES } from './auth/session.ts';

/**
 * One way out for every refusal, so the ones the boundary raises itself go
 * through the register's constructor and the status table like any other,
 * and none of them mints a code by hand.
 */
export function refuse(context: Context, refusal: CommandRefusal): Response {
  context.set(REFUSAL, refusal.code);
  // `refused: true` is the flag that makes this a refusal on the wire and not
  // merely a status code. A caller reading the status alone cannot tell a
  // decision the server made from a server that fell over, and the mounted
  // app's client says so in as many words: a non-2xx with no refusal body is
  // drawn as *unavailable*, because calling it denied would invent an
  // authority decision nobody made. Without the flag every refusal this
  // boundary returns arrived there as an outage.
  return context.json(
    { refused: true, code: refusal.code, names: refusal.names, fixes: refusal.fixes },
    statusOf(refusal.code),
  );
}

/**
 * The provider's key set could not be reached, so no credential was checked.
 * Not a refusal: no `refused` flag, the page keeps its session, nothing counted.
 */
export function unavailable(context: Context): Response {
  context.set(REFUSAL, 'SERVICE_UNAVAILABLE');
  return context.json({ code: 'SERVICE_UNAVAILABLE', names: [], fixes: [RETRY] }, 503);
}

export const RETRY =
  'The service could not complete the request. Retry; if it persists, check /api/health.';
export const PRESENTED = 'presented';
export const REFUSAL = 'refusal';
export const HANDED_OUT = 'handed-out';
export const NO_CREDENTIAL = 'no-credential';

export const SIGN_IN = 'Sign in. This endpoint reads the caller from verified authentication only.';
export const CROSS_SITE = (): CommandRefusal =>
  refuseCommand('AUTH_CROSS_SITE', [], CROSS_SITE_FIXES);
export const MISMATCH = (): CommandRefusal =>
  refuseCommand('AUTH_SESSION_MISMATCH', [], MISMATCH_FIXES);
export const OBJECT = 'Send a JSON object holding the command’s own fields.';

/** The largest body a surface route reads. Files go by signed link, never through the API. */
export const MAX_BODY_BYTES = 1_048_576;

/**
 * A body that is not an object is refused rather than coerced into one, and
 * so is one over `MAX_BODY_BYTES`.
 *
 * So is one with no canonical form. `JSON.parse` reads a number too large for
 * a double, 1e400, as Infinity, and every entry takes the payload digest
 * before anything else, so that body would fault with nothing recorded.
 * Here it is a malformed body like any other.
 */
export async function readObject(
  context: Context,
): Promise<Readonly<Record<string, unknown>> | undefined> {
  try {
    const text = await readLimited(context.req.raw, MAX_BODY_BYTES);
    if (text === undefined) return undefined;
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    canonicalPayload(parsed);
    return parsed as Readonly<Record<string, unknown>>;
  } catch {
    return undefined;
  }
}

/**
 * The body as text, or nothing past `limit` bytes: counted as they arrive, so
 * a body with no Content-Length, or a wrong one, stops at the limit.
 */
export async function readLimited(request: Request, limit: number): Promise<string | undefined> {
  if (Number(request.headers.get('content-length')) > limit) return undefined;
  let total = 0;
  const counted = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > limit) controller.error(new RangeError('over the body limit'));
        else controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(counted).text();
  } catch {
    return undefined;
  }
}
