// SPDX-License-Identifier: AGPL-3.0-only
//
// Custody's `object` message: a media store call custody builds, signs and
// sends itself, with a `sigv4` credential that never leaves this process.
// The caller names the credential, an operation, its operands and one
// absolute deadline, and nothing else: no origin, bucket, method, header or
// query is ever the caller's. Each operation takes an exact set of operands,
// each checked before anything is signed. The bucket, region and origin come
// from the credential and its listed destination alone. `sign_part` and
// `sign_read` answer a presigned URL and send nothing; every other operation
// is one request (`complete`: a fresh parts list, then the completion; `head`:
// a second ask when the first answers 404; each under the same deadline) read
// by its closed schema (`object-answers.ts`).
//
// What goes back is a few checked fields or a fault's name, never the
// store's words: no document, header value or error text. A store-supplied
// string the caller keeps (an upload id, a location, an object's tag) is
// withheld whole when it spells the secret. A range is read with a margin on
// each side as long as the longest spelling of the secret with every
// character percent-escaped, and the whole window checked, as written and
// percent-decoded. So a spelling escaped in any mix and split between ranges
// the caller joins lies whole inside the window of each range that holds any
// of it, which is withheld; only the asked bytes go back, as base64.
//
// How a request leaves is handed in (`ObjectSender`): custody's process gives
// its pinned socket, and the hosted media gate, the one other holder of a
// media store key (`apps/media-gate/`), its one fixed origin.

import type { StoredCredential } from './credentials.ts';
import type { Destination } from './egress.ts';
import {
  abortDays,
  abortedUpload,
  bucketLocation,
  completedUpload,
  headObject,
  listedParts,
  MOST_LIST_BYTES,
  objectAbsence,
  openedUpload,
  removedObject,
  type StorePart,
} from './object-answers.ts';
import {
  answered,
  fault,
  kept,
  refused,
  replyOf,
  signedSend,
  type Call,
  type Message,
} from './object-call.ts';
import type { ObjectSender } from './object-send.ts';
import { signTransfer } from './object-signature.ts';
import { rangeMargin, spelledIn, withholds } from './redaction.ts';
import { isInt, MOST_AHEAD_MS, opOf, type ObjectOp } from './object-operands.ts';

const NAMESPACE = 'http://s3.amazonaws.com/doc/2006-03-01/';

/** The parts of an upload, read fresh. */
async function partsListed(call: Call, key: string, uploadId: string) {
  const reply = await signedSend(
    call,
    'GET',
    key,
    [
      ['max-parts', '1000'],
      ['uploadId', uploadId],
    ],
    {
      most: MOST_LIST_BYTES,
    },
  );
  if (!reply.ok) return { failed: reply.fault, sent: reply.sent } as const;
  return listedParts(reply, { bucket: call.credential.store.bucket, key, uploadId });
}

const escapedTag = (etag: string): string => etag.replaceAll('"', '&quot;');

/** The completion body, built here from the ETags the store itself just listed. */
const completionOf = (parts: readonly StorePart[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload xmlns="${NAMESPACE}">${parts
    .map(
      (part) =>
        `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${escapedTag(part.etag)}</ETag></Part>`,
    )
    .join('')}</CompleteMultipartUpload>`;

async function complete(call: Call, key: string, uploadId: string, asked: readonly number[]) {
  const listed = await partsListed(call, key, uploadId);
  if (typeof listed === 'object' && 'failed' in listed) return fault(listed.failed, listed.sent);
  if (listed === 'unknown') return answered({ unknown: true });
  if (typeof listed === 'string') return fault(listed, true);
  const byNumber = new Map(listed.value.map((part) => [part.partNumber, part]));
  const chosen = asked.map((number) => byNumber.get(number));
  if (chosen.some((part) => part === undefined)) return fault('malformed', true);
  const reply = await signedSend(call, 'POST', key, [['uploadId', uploadId]], {
    headers: { 'content-type': 'application/xml' },
    body: completionOf(chosen as StorePart[]),
  });
  // The fresh list was already written, so the completion's call was sent whatever this leg did.
  if (!reply.ok) return fault(reply.fault, true);
  return replyOf(
    completedUpload(reply, call.credential.store.bucket, key),
    () => ({ completed: true }),
    {
      unknown: true,
    },
  );
}

const RANGE = /^bytes ([0-9]{1,16})-([0-9]{1,16})\/([0-9]{1,16})$/u;

async function range(call: Call, key: string, from: number, length: number) {
  const margin = rangeMargin(call.credential);
  const start = Math.max(0, from - margin);
  // The asked end is a safe integer; the margin past it stops at the largest one.
  const last = Math.min(Number.MAX_SAFE_INTEGER, from + length - 1 + margin);
  const reply = await signedSend(call, 'GET', key, [], {
    headers: { range: `bytes=${start}-${last}` },
    most: last - start + 1,
  });
  if (!reply.ok) return fault(reply.fault, reply.sent);
  if (reply.status !== 206) return fault('status', true);
  const [, first = '', end = '', total = ''] = RANGE.exec(reply.contentRange ?? '') ?? [];
  const answeredEnd = Math.min(last, Number(total) - 1);
  const exact =
    Number(first) === start &&
    Number(end) === answeredEnd &&
    answeredEnd >= from + length - 1 &&
    reply.bytes.byteLength === answeredEnd - start + 1;
  if (!exact) return fault('malformed', true);
  if (spelledIn(Buffer.from(reply.bytes).toString('latin1'), call.credential)) {
    return fault('withheld', true);
  }
  const asked = reply.bytes.subarray(from - start, from - start + length);
  return answered({ bytes: Buffer.from(asked).toString('base64') });
}

/** A presigned URL for one object and purpose, until its life ends; nothing is sent. */
function presigned(call: Call, shape: Message, method: 'PUT' | 'GET'): Message {
  const { bucket, region, keyId } = call.credential.store;
  const life = shape['lifeSeconds'] as number;
  const query: Record<string, string> =
    method === 'PUT'
      ? { partNumber: String(shape['partNumber']), uploadId: shape['uploadId'] as string }
      : shape['disposition'] === 'attachment'
        ? { 'response-content-disposition': 'attachment' }
        : {};
  const at = new Date(Math.floor(call.now() / 1000) * 1000);
  const url = signTransfer(
    {
      endpoint: call.origin,
      bucket,
      region,
      accessKeyId: keyId,
      secretAccessKey: call.credential.value,
    },
    { method, key: shape['key'] as string, query, at, lifeSeconds: life },
  );
  return answered({ url, expiresAt: new Date(at.getTime() + life * 1000).toISOString() });
}

/** A parts list as the caller is given it: numbers and sizes, never an ETag. */
const partsAnswer = (value: readonly StorePart[]): Message => ({
  parts: value.map(({ partNumber, byteCount }) => ({ partNumber, byteCount })),
});

/** Each sent operation: its request and how its answer is read. */
async function carried(call: Call, op: ObjectOp, shape: Message): Promise<Message> {
  const key = shape['key'] as string;
  const uploadId = shape['uploadId'] as string;
  const { bucket } = call.credential.store;
  switch (op) {
    case 'sign_part':
      return presigned(call, shape, 'PUT');
    case 'sign_read':
      return presigned(call, shape, 'GET');
    case 'complete':
      return await complete(call, key, uploadId, shape['parts'] as number[]);
    case 'head':
      return await head(call, key);
    case 'range':
      return await range(call, key, shape['from'] as number, shape['length'] as number);
    case 'list': {
      const listed = await partsListed(call, key, uploadId);
      if (typeof listed === 'object' && 'failed' in listed)
        return fault(listed.failed, listed.sent);
      return replyOf(listed, partsAnswer, { unknown: true });
    }
    default:
      return await single(call, op, key, uploadId, bucket);
  }
}

/**
 * What the store holds under a key. A HEAD that answers 404 is asked again as a GET of the first
 * byte, under the same deadline, for the reason a HEAD cannot give: only the store's own word
 * that it has no such key is absence, and a wrong bucket is a fault.
 */
async function head(call: Call, key: string): Promise<Message> {
  const reply = await signedSend(call, 'HEAD', key, []);
  if (!reply.ok) return fault(reply.fault, reply.sent);
  const read = headObject(reply);
  if (typeof read === 'object') return kept(call, read.value.tag, { ...read.value });
  if (read !== 'unknown') return fault(read, true);
  const why = await signedSend(call, 'GET', key, [], { headers: { range: 'bytes=0-0' } });
  if (!why.ok) return fault(why.fault, true);
  return replyOf(objectAbsence(why), () => ({}), { absent: true });
}

/** The operations that are one request and one read. */
async function single(call: Call, op: ObjectOp, key: string, uploadId: string, bucket: string) {
  const asks: Readonly<Record<string, Parameters<typeof signedSend>>> = {
    open: [call, 'POST', key, [['uploads', '']]],
    abort: [call, 'DELETE', key, [['uploadId', uploadId]]],
    remove: [call, 'DELETE', key, []],
    locate: [call, 'GET', undefined, [['location', '']]],
    lifecycle: [call, 'GET', undefined, [['lifecycle', '']]],
  };
  const ask = asks[op];
  if (ask === undefined) return refused('CUSTODY_REQUEST_MALFORMED');
  const reply = await signedSend(...ask);
  if (!reply.ok) return fault(reply.fault, reply.sent);
  switch (op) {
    case 'open': {
      const read = openedUpload(reply, bucket, key);
      return typeof read === 'string'
        ? fault(read === 'unknown' ? 'status' : read, true)
        : kept(call, read.value, { uploadId: read.value });
    }
    case 'abort':
      return replyOf(abortedUpload(reply), () => ({ aborted: true }), { unknown: true });
    case 'remove':
      return replyOf(removedObject(reply), () => ({ removed: true }), { unknown: true });
    case 'locate': {
      const read = bucketLocation(reply);
      return typeof read === 'string'
        ? fault(read === 'unknown' ? 'status' : read, true)
        : withholds([read.value, bucket], call.credential)
          ? fault('withheld', true)
          : answered({ location: read.value, bucket });
    }
    default:
      return replyOf(abortDays(reply), (days) => ({ abortDays: days }), { abortDays: null });
  }
}

/**
 * Custody's answer to an `object` message: refused before anything is signed
 * when its shape, credential or deadline does not hold; else the operation's
 * answer or the fault it met.
 */
export async function objectReply(
  shape: Message,
  credentials: ReadonlyMap<string, StoredCredential>,
  destinations: ReadonlyMap<string, Destination>,
  send: ObjectSender,
  now: () => number = Date.now,
): Promise<Message> {
  const ref = shape['credentialRef'];
  const credential = typeof ref === 'string' ? credentials.get(ref) : undefined;
  const op = opOf(shape);
  const deadlineAt = shape['deadlineAt'];
  if (op === undefined || !isInt(deadlineAt, 0, now() + MOST_AHEAD_MS)) {
    return refused('CUSTODY_REQUEST_MALFORMED');
  }
  const destination =
    credential === undefined ? undefined : destinations.get(credential.destination);
  if (
    credential?.scheme !== 'sigv4' ||
    credential.store === undefined ||
    destination === undefined
  ) {
    return refused('CUSTODY_CREDENTIAL_UNKNOWN');
  }
  if (deadlineAt <= now()) return refused('SEND_LAPSED');
  const call: Call = {
    credential: credential as Call['credential'],
    origin: destination.origin,
    deadlineAt,
    now,
    send,
  };
  return await carried(call, op, shape);
}
