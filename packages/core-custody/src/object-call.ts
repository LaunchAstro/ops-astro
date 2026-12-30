// SPDX-License-Identifier: AGPL-3.0-only
//
// One media store call inside custody: its context (the `sigv4` key pair, its
// bucket, its origin, the deadline and how a request leaves), the one signed
// request it sends, and the replies custody gives the caller: a few checked
// fields, a fault's name or a refusal, and a store string the caller keeps
// withheld whole when it spells the secret (`object-message.ts` runs the
// operations). It opens no socket: the sender is handed in, and only its types
// are imported, so what holds the key without Node's sockets loads none.

import type { StoredCredential } from './credentials.ts';
import { MOST_CONTROL_BYTES, type Read } from './object-answers.ts';
import type { ObjectReply, ObjectRequest, ObjectSender, SendFault } from './object-send.ts';
import { canonicalQuery, EMPTY_PAYLOAD, payloadHashOf, signedHeaders } from './object-signature.ts';
import { withholds } from './redaction.ts';

export type Message = Record<string, unknown>;

export const refused = (code: string): Message => ({ type: 'refused', code });
export const fault = (
  name: SendFault | 'malformed' | 'status' | 'withheld',
  sent: boolean,
): Message => ({
  type: 'object_fault',
  fault: name,
  sent,
});
export const answered = (answer: Message): Message => ({ type: 'object_answer', answer });

/** One store call's context: the credential's key pair, its bucket, its origin, the deadline and the sender. */
export interface Call {
  readonly credential: StoredCredential & {
    readonly store: NonNullable<StoredCredential['store']>;
  };
  readonly origin: string;
  readonly deadlineAt: number;
  readonly now: () => number;
  readonly send: ObjectSender;
}

/** Send one signed request: the path under the bucket, an empty-valued query allowed. */
export async function signedSend(
  call: Call,
  method: ObjectRequest['method'],
  key: string | undefined,
  query: readonly (readonly [string, string])[],
  extras: {
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly most?: number;
  } = {},
): Promise<ObjectReply> {
  const { bucket, region, keyId } = call.credential.store;
  const path = key === undefined ? `/${bucket}` : `/${bucket}/${key}`;
  const search = canonicalQuery(query);
  const url = new URL(`${path}${search === '' ? '' : `?${search}`}`, call.origin);
  const body = extras.body ?? '';
  const headers = signedHeaders(
    { region, accessKeyId: keyId, secretAccessKey: call.credential.value },
    {
      method,
      host: url.host,
      path,
      query,
      headers: extras.headers ?? {},
      payloadHash: body === '' ? EMPTY_PAYLOAD : payloadHashOf(body),
      at: new Date(call.now()),
    },
  );
  return await call.send(
    {
      method,
      url,
      headers,
      body,
      deadlineAt: call.deadlineAt,
      mostBytes: extras.most ?? MOST_CONTROL_BYTES,
    },
    call.now,
  );
}

/** A read answer as the message custody sends back: its value, the store's "none", or a fault. */
export function replyOf<T>(read: Read<T>, answer: (value: T) => Message, none: Message): Message {
  if (read === 'unknown') return answered(none);
  if (read === 'malformed' || read === 'status') return fault(read, true);
  return answered(answer(read.value));
}

/** One store string the caller keeps, withheld whole when it spells the secret. */
export const kept = (call: Call, value: string, answer: Message): Message =>
  withholds([value], call.credential) ? fault('withheld', true) : answered(answer);
