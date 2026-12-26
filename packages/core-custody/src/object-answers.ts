// SPDX-License-Identifier: AGPL-3.0-only
//
// What each media store call may answer, read by its closed schema
// (`object-xml.ts`) and cut to the few fields the caller is given. Its one
// caller is custody's `object` message, in custody's own process, so it
// imports nothing beyond custody's own modules.
//
// A success is one status and one document: any other status, an `Error`
// root at any status, or a document outside the schema is no success. Only
// `NoSuchUpload` (and `NoSuchLifecycleConfiguration` for the lifecycle read)
// is read out of an error document, as the store's word that it holds no
// such upload; any other error is a failed call. A part's ETag stays in
// custody for the completion it builds; the caller gets numbers and sizes. An
// object's own ETag is its tag (`storeTag`): `head` answers it beside the
// length, so a read can be tied to the very object a scan saw (#4003).

import { errorCode, readXml, rootShaped, type Schema, type Shaped } from './object-xml.ts';

/** Most bytes of a control answer, and of a parts list of up to 1,000 parts. */
export const MOST_CONTROL_BYTES: number = 64 * 1024;
export const MOST_LIST_BYTES: number = 256 * 1024;

const DIGITS = /^(?:0|[1-9][0-9]{0,15})$/u;
const PART_NUMBER = /^(?:[1-9][0-9]{0,3}|10000)$/u;
const ETAG = /^"?[A-Za-z0-9-]{1,128}"?$/u;
const UPLOAD_ID = /^[A-Za-z0-9._~+/=-]{1,512}$/u;
const NAME = /^[!-~]{1,1024}$/u;
const ANY = /^[^<>]{0,1024}$/u;
const BOOLEAN = /^(?:true|false)$/u;
const LOCATION = /^[A-Za-z0-9-]{0,32}$/u;

const PERSON: Schema = { ID: { text: ANY }, DisplayName: { text: ANY } };

const INITIATED: Schema = {
  Bucket: { text: NAME, required: true },
  Key: { text: NAME, required: true },
  UploadId: { text: UPLOAD_ID, required: true },
};

const PART: Schema = {
  PartNumber: { text: PART_NUMBER, required: true },
  LastModified: { text: ANY },
  ETag: { text: ETAG, required: true },
  Size: { text: DIGITS, required: true },
};

const LISTED: Schema = {
  Bucket: { text: NAME, required: true },
  Key: { text: NAME, required: true },
  UploadId: { text: UPLOAD_ID, required: true },
  PartNumberMarker: { text: DIGITS },
  NextPartNumberMarker: { text: DIGITS },
  MaxParts: { text: DIGITS },
  IsTruncated: { text: BOOLEAN, required: true },
  StorageClass: { text: ANY },
  Initiator: { node: PERSON },
  Owner: { node: PERSON },
  Part: { node: PART, most: 1_000 },
};

const COMPLETED: Schema = {
  Location: { text: ANY },
  Bucket: { text: NAME, required: true },
  Key: { text: NAME, required: true },
  ETag: { text: ETAG, required: true },
};

const FILTER: Schema = {
  Prefix: { text: ANY },
  ObjectSizeGreaterThan: { text: DIGITS },
  ObjectSizeLessThan: { text: DIGITS },
};

const RULE: Schema = {
  ID: { text: ANY },
  Status: { text: /^(?:Enabled|Disabled)$/u, required: true },
  Filter: { node: FILTER },
  Prefix: { text: ANY },
  Expiration: { node: { Days: { text: DIGITS }, Date: { text: ANY } } },
  Transition: {
    node: { Days: { text: DIGITS }, Date: { text: ANY }, StorageClass: { text: ANY } },
    most: 8,
  },
  AbortIncompleteMultipartUpload: {
    node: { DaysAfterInitiation: { text: DIGITS, required: true } },
  },
};

const LIFECYCLE: Schema = { Rule: { node: RULE, most: 100 } };

export interface StorePart {
  readonly partNumber: number;
  readonly byteCount: number;
  readonly etag: string;
}

/** What one call's answer reads as: its fields, the store's "no such upload", or no success. */
export type Read<T> = { readonly value: T } | 'unknown' | 'malformed' | 'status';

/** A store's answer as the sender read it: its status, three header values and its body within its limit. */
export interface StoreAnswer {
  readonly status: number;
  readonly contentLength: string | undefined;
  readonly contentRange: string | undefined;
  readonly etag: string | undefined;
  readonly bytes: Uint8Array;
}

type Ok = StoreAnswer;

/** The store's word that it holds no such upload (or lifecycle), read only from a 404 error document. */
const saysNone = (reply: Ok, code: string): boolean =>
  reply.status === 404 && errorCode(reply.bytes, MOST_CONTROL_BYTES) === code;

/** A document of this root at status 200, or why not. */
function documentOf(reply: Ok, root: string, schema: Schema, most: number): Read<Shaped> {
  if (reply.status !== 200) return 'status';
  const shaped = rootShaped(reply.bytes, most, root, schema);
  return shaped === undefined ? 'malformed' : { value: shaped };
}

/** The upload id an open answered, for this bucket and key. */
export function openedUpload(reply: Ok, bucket: string, key: string): Read<string> {
  const read = documentOf(reply, 'InitiateMultipartUploadResult', INITIATED, MOST_CONTROL_BYTES);
  if (typeof read === 'string') return read;
  const { Bucket, Key, UploadId } = read.value;
  return Bucket === bucket && Key === key ? { value: UploadId as string } : 'malformed';
}

/** Every part of this upload in number order, or `unknown` when the store holds no such upload. */
export function listedParts(
  reply: Ok,
  expected: { readonly bucket: string; readonly key: string; readonly uploadId: string },
): Read<readonly StorePart[]> {
  if (saysNone(reply, 'NoSuchUpload')) return 'unknown';
  const read = documentOf(reply, 'ListPartsResult', LISTED, MOST_LIST_BYTES);
  if (typeof read === 'string') return read;
  const { Bucket, Key, UploadId, IsTruncated } = read.value;
  // A partial list is never completed: a truncated answer is refused, not paged into a guess.
  const ours = Bucket === expected.bucket && Key === expected.key && UploadId === expected.uploadId;
  if (!ours || IsTruncated !== 'false') return 'malformed';
  const listed = (read.value['Part'] ?? []) as readonly Shaped[];
  const parts = listed.map((part) => ({
    partNumber: Number(part['PartNumber']),
    byteCount: Number(part['Size']),
    etag: part['ETag'] as string,
  }));
  const ordered = parts.every(
    (part, at) =>
      Number.isSafeInteger(part.byteCount) &&
      (at === 0 || (parts[at - 1]?.partNumber ?? 0) < part.partNumber),
  );
  return ordered ? { value: parts } : 'malformed';
}

/** A completion's answer: done for this bucket and key; a 200 carrying an error is no success. */
export function completedUpload(reply: Ok, bucket: string, key: string): Read<true> {
  if (saysNone(reply, 'NoSuchUpload')) return 'unknown';
  if (errorCode(reply.bytes, MOST_CONTROL_BYTES) !== undefined) return 'status';
  const read = documentOf(reply, 'CompleteMultipartUploadResult', COMPLETED, MOST_CONTROL_BYTES);
  if (typeof read === 'string') return read;
  return read.value['Bucket'] === bucket && read.value['Key'] === key
    ? { value: true }
    : 'malformed';
}

/** An abort: 204 with no body, or the store's word that it holds no such upload. */
export function abortedUpload(reply: Ok): Read<true> {
  if (saysNone(reply, 'NoSuchUpload')) return 'unknown';
  if (reply.status !== 204) return 'status';
  return reply.bytes.byteLength === 0 ? { value: true } : 'malformed';
}

/** A removal: 204, or 200 with no body; S3 answers so for a key it never held. */
export function removedObject(reply: Ok): Read<true> {
  if (reply.status !== 204 && reply.status !== 200) return 'status';
  return reply.bytes.byteLength === 0 ? { value: true } : 'malformed';
}

/** One strong ETag, quoted as HTTP writes it: no weak one, no list, no other character. */
const STRONG_TAG = /^"([A-Za-z0-9-]{1,128})"$/u;

/**
 * An object's tag from its answer's `etag` header, without the quotes; undefined for a header
 * that is no single strong tag. Every reader of a tag uses this one rule, so the tag a scan
 * reports from its own GET and the one a `head` answers later compare as they are.
 */
export const storeTag = (etag: string | undefined): string | undefined =>
  STRONG_TAG.exec(etag ?? '')?.[1];

export interface StoredObjectHead {
  readonly byteCount: number;
  readonly tag: string;
}

/**
 * Why a HEAD answered 404, from the answer to a GET of the same key: `unknown`, no such object,
 * on the store's `NoSuchKey` alone; for a missing bucket or any other word, no success.
 */
export const objectAbsence = (reply: Ok): 'unknown' | 'status' =>
  saysNone(reply, 'NoSuchKey') ? 'unknown' : 'status';

/**
 * A HEAD's length and tag. `unknown` is its 404, which has no body to say why: a missing bucket
 * answers one as well, so it is no word yet that the object is absent (`objectAbsence`).
 */
export function headObject(reply: Ok): Read<StoredObjectHead> {
  if (reply.status === 404) return 'unknown';
  if (reply.status !== 200) return 'status';
  const length = reply.contentLength ?? '';
  const tag = storeTag(reply.etag);
  return DIGITS.test(length) && Number.isSafeInteger(Number(length)) && tag !== undefined
    ? { value: { byteCount: Number(length), tag } }
    : 'malformed';
}

/** The bucket's reported location, possibly empty: the text of one `LocationConstraint` root. */
export function bucketLocation(reply: Ok): Read<string> {
  if (reply.status !== 200) return 'status';
  const root = readXml(reply.bytes, MOST_CONTROL_BYTES);
  if (root?.name !== 'LocationConstraint' || root.children.length > 0) return 'malformed';
  return LOCATION.test(root.text) ? { value: root.text } : 'malformed';
}

/**
 * The fewest days after which an enabled rule covering the whole bucket
 * aborts an incomplete upload: no filter, or an empty prefix and no size
 * bound. Null when no rule does so, or the bucket has no lifecycle at all.
 */
export function abortDays(reply: Ok): Read<number | null> {
  if (saysNone(reply, 'NoSuchLifecycleConfiguration')) return { value: null };
  const read = documentOf(reply, 'LifecycleConfiguration', LIFECYCLE, MOST_CONTROL_BYTES);
  if (typeof read === 'string') return read;
  const days = ((read.value['Rule'] ?? []) as readonly Shaped[])
    .filter((rule) => rule['Status'] === 'Enabled' && wholeBucket(rule))
    .map(
      (rule) =>
        (rule['AbortIncompleteMultipartUpload'] as Shaped | undefined)?.['DaysAfterInitiation'],
    )
    .filter((value): value is string => typeof value === 'string')
    .map(Number);
  if (!days.every((day) => Number.isSafeInteger(day))) return 'malformed';
  return { value: days.length === 0 ? null : Math.min(...days) };
}

/** A rule with no condition that narrows it: no filter, or an empty prefix alone. */
function wholeBucket(rule: Shaped): boolean {
  const prefix = rule['Prefix'];
  const filter = rule['Filter'] as Shaped | undefined;
  if (prefix !== undefined && prefix !== '') return false;
  if (filter === undefined) return true;
  const names = Object.keys(filter);
  return names.every((name) => name === 'Prefix') && (filter['Prefix'] ?? '') === '';
}
