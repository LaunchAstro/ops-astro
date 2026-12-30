// SPDX-License-Identifier: AGPL-3.0-only
import type {
  ObjectTransfers,
  SignedTransfer,
  StoredHead,
  StoredPart,
  TransferRefusal,
} from '../../core-records/src/index.ts';
import type { ObjectCall } from './custody-object.ts';

const UNAVAILABLE: TransferRefusal = { refused: 'STORE_UNAVAILABLE' };
const UNKNOWN: TransferRefusal = { refused: 'UPLOAD_UNKNOWN' };
const CHANGED: TransferRefusal = { refused: 'OBJECT_CHANGED' };
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY = new RegExp(`^${UUID}/${UUID}/${UUID}/${UUID}$`, 'u');
const only = (answer: Readonly<Record<string, unknown>>, ...keys: string[]): boolean =>
  Object.keys(answer).length === keys.length && keys.every((key) => Object.hasOwn(answer, key));
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
/** A `head` answer read whole: the length and the tag, or undefined for anything else. */
const headOf = (answer: Readonly<Record<string, unknown>>): StoredHead | undefined => {
  const { byteCount, tag } = answer;
  return only(answer, 'byteCount', 'tag') &&
    count(byteCount) &&
    typeof tag === 'string' &&
    /^[A-Za-z0-9-]{1,128}$/u.test(tag)
    ? { byteCount, tag }
    : undefined;
};

type Ask = (
  op: string,
  operands: Readonly<Record<string, unknown>>,
  deadlineAt?: number,
) => Promise<Readonly<Record<string, unknown>>>;

function boundAsk(custody: { readonly object: ObjectCall }, ref: string, businessId: string): Ask {
  return async (
    op: string,
    operands: Readonly<Record<string, unknown>>,
    deadlineAt = Date.now() + 30_000,
  ): Promise<Readonly<Record<string, unknown>>> => {
    const key = operands['key'];
    if (
      key !== undefined &&
      (typeof key !== 'string' || !KEY.test(key) || key.split('/')[0] !== businessId)
    )
      return {};
    if (!Number.isSafeInteger(deadlineAt) || deadlineAt <= Date.now()) return {};
    try {
      const result = await custody.object(ref, op, operands, deadlineAt);
      return result.kind === 'answer' ? result.answer : {};
    } catch {
      return {};
    }
  };
}

/** Caller-side adapter. The business comes from the admitted transaction, never the object key. */
export function custodyObjectStore(
  custody: { readonly object: ObjectCall },
  ref: string,
  businessId: string,
): ObjectTransfers {
  return new MediaStore(boundAsk(custody, ref, businessId));
}

class MediaStore implements ObjectTransfers {
  readonly #ask: Ask;
  constructor(ask: Ask) {
    this.#ask = ask;
  }
  #signed = async (
    op: 'sign_part' | 'sign_read',
    operands: Readonly<Record<string, unknown>>,
    deadlineAt?: number,
  ): Promise<SignedTransfer | TransferRefusal> => {
    const answer = await this.#ask(op, operands, deadlineAt);
    if (only(answer, 'changed') && answer['changed'] === true) return CHANGED;
    return only(answer, 'url', 'expiresAt') &&
      typeof answer['url'] === 'string' &&
      typeof answer['expiresAt'] === 'string'
      ? {
          url: answer['url'],
          expiresAt: answer['expiresAt'],
          method: op === 'sign_part' ? 'PUT' : 'GET',
        }
      : UNAVAILABLE;
  };
  readonly partBytes = 64 * 1024 * 1024;
  readonly open: ObjectTransfers['open'] = async (key, deadlineAt) => {
    const answer = await this.#ask('open', { key }, deadlineAt);
    return only(answer, 'uploadId') &&
      typeof answer['uploadId'] === 'string' &&
      /^[A-Za-z0-9._~+/=-]{1,512}$/u.test(answer['uploadId'])
      ? { uploadId: answer['uploadId'] }
      : UNAVAILABLE;
  };
  readonly signPart: ObjectTransfers['signPart'] = async (
    key,
    uploadId,
    partNumber,
    lifeSeconds,
    deadlineAt,
  ) => await this.#signed('sign_part', { key, uploadId, partNumber, lifeSeconds }, deadlineAt);
  readonly signRead: ObjectTransfers['signRead'] = async (
    key,
    lifeSeconds,
    deadlineAt,
    disposition,
    expectedTag,
  ) =>
    await this.#signed(
      'sign_read',
      {
        key,
        lifeSeconds,
        ...(disposition === undefined ? {} : { disposition }),
        // Read by the hosted gate alone; custody's own process signs untied reads and refuses it.
        ...(expectedTag === undefined ? {} : { tag: expectedTag }),
      },
      deadlineAt,
    );
  readonly head: ObjectTransfers['head'] = async (key, deadlineAt) => {
    const answer = await this.#ask('head', { key }, deadlineAt);
    if (only(answer, 'absent') && answer['absent'] === true) return { absent: true };
    return headOf(answer) ?? UNAVAILABLE;
  };
  readonly listParts: ObjectTransfers['listParts'] = async (key, uploadId, deadlineAt) => {
    const answer = await this.#ask('list', { key, uploadId }, deadlineAt);
    if (only(answer, 'unknown') && answer['unknown'] === true) return UNKNOWN;
    if (!only(answer, 'parts') || !Array.isArray(answer['parts']) || answer['parts'].length > 1000)
      return UNAVAILABLE;
    const parts: StoredPart[] = [];
    for (const part of answer['parts'] as unknown[]) {
      if (typeof part !== 'object' || part === null) return UNAVAILABLE;
      const value = part as Record<string, unknown>;
      if (
        !only(value, 'partNumber', 'byteCount') ||
        !count(value['partNumber']) ||
        value['partNumber'] < 1 ||
        value['partNumber'] > 10_000 ||
        !count(value['byteCount']) ||
        parts.some((p) => p.partNumber === value['partNumber'])
      )
        return UNAVAILABLE;
      parts.push({ partNumber: value['partNumber'], byteCount: value['byteCount'] });
    }
    return parts;
  };
  readonly complete: ObjectTransfers['complete'] = async (
    key,
    uploadId,
    parts,
    deadlineAt = Date.now() + 30_000,
  ) => {
    const answer = await this.#ask('complete', { key, uploadId, parts }, deadlineAt);
    if (only(answer, 'unknown') && answer['unknown'] === true) return UNKNOWN;
    if (!only(answer, 'completed') || answer['completed'] !== true) return UNAVAILABLE;
    const head = headOf(await this.#ask('head', { key }, deadlineAt));
    return head === undefined ? UNAVAILABLE : { byteCount: head.byteCount, digest: null };
  };
  readonly abort: ObjectTransfers['abort'] = async (key, uploadId, deadlineAt) => {
    const answer = await this.#ask('abort', { key, uploadId }, deadlineAt);
    if (only(answer, 'unknown') && answer['unknown'] === true) return false;
    return only(answer, 'aborted') && answer['aborted'] === true ? true : UNAVAILABLE;
  };
  readonly remove: ObjectTransfers['remove'] = async (key, deadlineAt) => {
    const answer = await this.#ask('remove', { key }, deadlineAt);
    return only(answer, 'removed') && answer['removed'] === true ? true : UNAVAILABLE;
  };
  readonly readRange: ObjectTransfers['readRange'] = async (key, from, length, deadlineAt) => {
    const answer = await this.#ask('range', { key, from, length }, deadlineAt);
    if (!only(answer, 'bytes') || typeof answer['bytes'] !== 'string') return UNAVAILABLE;
    const bytes = Buffer.from(answer['bytes'], 'base64');
    return bytes.toString('base64') === answer['bytes'] && bytes.byteLength === length
      ? new Uint8Array(bytes)
      : UNAVAILABLE;
  };
  readonly readBack: ObjectTransfers['readBack'] = async (deadlineAt = Date.now() + 30_000) => {
    const location = await this.#ask('locate', {}, deadlineAt);
    if (
      !only(location, 'location', 'bucket') ||
      typeof location['location'] !== 'string' ||
      typeof location['bucket'] !== 'string'
    )
      return UNAVAILABLE;
    const lifecycle = await this.#ask('lifecycle', {}, deadlineAt);
    if (
      !only(lifecycle, 'abortDays') ||
      !count(lifecycle['abortDays']) ||
      lifecycle['abortDays'] < 1 ||
      lifecycle['abortDays'] > 7
    )
      return UNAVAILABLE;
    return {
      bucket: location['bucket'],
      location: location['location'],
      abortDays: lifecycle['abortDays'],
    };
  };
}
