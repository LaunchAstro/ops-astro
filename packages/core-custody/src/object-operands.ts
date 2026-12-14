// SPDX-License-Identifier: AGPL-3.0-only
//
// What a caller may ask of custody's `object` message (`object-message.ts`),
// and where a media store key pair may be bound. Custody's process loads it,
// so it imports nothing. Each operation takes an exact set of operands, each
// within its bounds; a message naming anything else is no request. An object
// key is four lower-case ids, so no path segment, query or escape can ride in
// it. A key pair's destination is a bare origin that takes no POST, no route,
// no header and no stream, so no dispatch can reach it, and it is HTTPS, or
// plain HTTP to this machine alone.

import type { StoredCredential } from './credentials.ts';
import type { Destination } from './egress.ts';

type Message = Record<string, unknown>;

export type ObjectOp =
  | 'sign_part'
  | 'sign_read'
  | 'open'
  | 'list'
  | 'complete'
  | 'abort'
  | 'remove'
  | 'head'
  | 'range'
  | 'locate'
  | 'lifecycle';

/** Each operation's operands, exactly: the envelope's own keys beside them, nothing else. */
const OPERANDS: Readonly<Record<ObjectOp, readonly string[]>> = {
  sign_part: ['key', 'lifeSeconds', 'partNumber', 'uploadId'],
  sign_read: ['key', 'lifeSeconds'],
  open: ['key'],
  list: ['key', 'uploadId'],
  complete: ['key', 'parts', 'uploadId'],
  abort: ['key', 'uploadId'],
  remove: ['key'],
  head: ['key'],
  range: ['from', 'key', 'length'],
  locate: [],
  lifecycle: [],
};
const ENVELOPE = ['credentialRef', 'deadlineAt', 'id', 'op', 'type'];

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** An object key: business, review, revision and asset ids, nothing a path or query could read otherwise. */
const KEY = new RegExp(`^${UUID}/${UUID}/${UUID}/${UUID}$`, 'u');
const UPLOAD_ID = /^[A-Za-z0-9._~+/=-]{1,512}$/u;
const MOST_PARTS = 1_000;
const MOST_PART_NUMBER = 10_000;
const MOST_LIFE_SECONDS = 3_600;
const MOST_RANGE = 1024 * 1024;
/** The furthest ahead a deadline may be: one call never holds its caller longer. */
export const MOST_AHEAD_MS = 60_000;

export const isInt = (value: unknown, least: number, most: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= least && value <= most;

/** Strictly ascending part numbers, one to a thousand of them. */
const partsOf = (value: unknown): value is readonly number[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= MOST_PARTS &&
  value.every(
    (part, at) =>
      isInt(part, 1, MOST_PART_NUMBER) && (at === 0 || (value[at - 1] as number) < part),
  );

/** Whether each operand of this operation is present and in bounds. */
function operandsHold(op: ObjectOp, shape: Message): boolean {
  const { key, uploadId, partNumber, lifeSeconds, parts, from, length } = shape;
  const checks: Readonly<Record<string, () => boolean>> = {
    key: () => typeof key === 'string' && KEY.test(key),
    uploadId: () => typeof uploadId === 'string' && UPLOAD_ID.test(uploadId),
    partNumber: () => isInt(partNumber, 1, MOST_PART_NUMBER),
    lifeSeconds: () => isInt(lifeSeconds, 1, MOST_LIFE_SECONDS),
    parts: () => partsOf(parts),
    from: () => isInt(from, 0, Number.MAX_SAFE_INTEGER),
    // The asked range's last byte, `from + length - 1`, is a safe integer too.
    length: () =>
      isInt(length, 1, MOST_RANGE) && isInt(from, 0, Number.MAX_SAFE_INTEGER - length + 1),
  };
  return OPERANDS[op].every((name) => checks[name]?.() === true);
}

/** The operation a message asks, when its keys are exactly that operation's and each holds. */
export function opOf(shape: Message): ObjectOp | undefined {
  const op = shape['op'];
  if (typeof op !== 'string' || !Object.hasOwn(OPERANDS, op)) return undefined;
  const asked = op as ObjectOp;
  const disposition = asked === 'sign_read' && Object.hasOwn(shape, 'disposition');
  if (disposition && shape['disposition'] !== 'attachment') return undefined;
  const keys = [...ENVELOPE, ...OPERANDS[asked], ...(disposition ? ['disposition'] : [])]
    .toSorted()
    .join();
  if (Object.keys(shape).toSorted().join() !== keys) return undefined;
  return operandsHold(asked, shape) ? asked : undefined;
}

/** Loopback hosts, the only ones a media store may be reached at over plain HTTP. */
const LOOPBACK: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** Whether a media store key pair's destination is bound as above. */
export function storeBound(destination: Destination | undefined): boolean {
  if (destination === undefined) return false;
  const { key: _key, origin, post, ...rest } = destination;
  const url = new URL(origin);
  const secure = url.protocol === 'https:' || LOOPBACK.has(url.hostname);
  return post === false && Object.keys(rest).length === 0 && secure;
}

/** The position of the first media store key pair bound otherwise, or -1 when every one is. */
export function unboundStore(
  credentials: ReadonlyMap<string, StoredCredential>,
  destinations: ReadonlyMap<string, Destination>,
): number {
  return [...credentials.values()].findIndex(
    (credential) =>
      credential.scheme === 'sigv4' && !storeBound(destinations.get(credential.destination)),
  );
}
