// SPDX-License-Identifier: AGPL-3.0-only
//
// Custody started against a local S3-shaped media store
// (`object-store-server.ts`) with a `sigv4` credential holding a planted
// secret, for custody's `object` message. The world's store is the store's
// own: a test reads what reached it (`seen`), changes what the bucket
// answers, or has one answer hostile. Nothing here reaches past this machine.

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCustody, type ProcessCustody } from '../../packages/core-custody/src/custody.ts';
import {
  BUCKET,
  KEY_ID,
  ObjectStore,
  xml,
  type Hostile,
  type Seen,
} from './object-store-server.ts';

export {
  BUCKET,
  errorDocument,
  KEY_ID,
  NAMESPACE,
  type Hostile,
  type Seen,
} from './object-store-server.ts';

export interface ObjectWorld {
  readonly custody: ProcessCustody;
  readonly origin: string;
  /** The planted secret half: it must never be seen outside custody and the store. */
  readonly secret: string;
  readonly seen: Seen[];
  readonly objects: Map<string, Uint8Array>;
  /** The lifecycle document the bucket answers, or undefined for none. */
  lifecycle: string | undefined;
  location: string;
  /** The next request matching `when` gets `answer` instead of the store's own. */
  answerNext(when: (seen: Seen) => boolean, answer: Hostile): void;
  /** Hold every answer from now on, unanswered, until `close`. */
  hold(): void;
  /** A caller's request to a URL custody presigned, as S3 checks it. */
  sendSigned(
    method: 'PUT' | 'GET',
    url: string,
    body?: Uint8Array,
  ): Promise<{ status: number; body: Uint8Array }>;
  writeCredentials(entries: unknown): string;
  close(): Promise<void>;
}

export const uuidKey = (): string =>
  [randomUUID(), randomUUID(), randomUUID(), randomUUID()].join('/');

/** A deadline this many milliseconds ahead on this machine's clock. */
export const within = (ms: number): number => Date.now() + ms;

const lifecycleOf = (days: number): string =>
  xml(
    'LifecycleConfiguration',
    `<Rule><ID>abort</ID><Status>Enabled</Status><Filter><Prefix></Prefix></Filter><AbortIncompleteMultipartUpload><DaysAfterInitiation>${days}</DaysAfterInitiation></AbortIncompleteMultipartUpload></Rule>`,
  );

/** A media store key pair's entry in custody's credential file, bound to `destination`. */
export const storeEntry = (destination: string, secret: string): Record<string, unknown> => ({
  ref: 'media_store',
  kind: 'cloud_credential',
  scheme: 'sigv4',
  account: 'media-account',
  destination,
  bucket: BUCKET,
  region: 'auto',
  keyId: KEY_ID,
  value: secret,
});

async function sendSigned(
  method: 'PUT' | 'GET',
  url: string,
  body?: Uint8Array,
): Promise<{ status: number; body: Uint8Array }> {
  const sent = await fetch(url, {
    method,
    ...(body === undefined ? {} : { body: Buffer.from(body) }),
  });
  return { status: sent.status, body: new Uint8Array(await sent.arrayBuffer()) };
}

function credentialWriter(folder: string): (entries: unknown) => string {
  return (entries) => {
    const file = join(folder, `credentials-${randomBytes(4).toString('hex')}.json`);
    writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
    return file;
  };
}

export async function openObjectWorld(
  options: { readonly secret?: string; readonly lifecycleDays?: number } = {},
): Promise<ObjectWorld> {
  const secret = options.secret ?? `media-canary-${randomBytes(12).toString('hex')}`;
  const folder = mkdtempSync(join(tmpdir(), 'object-store-'));
  const store = new ObjectStore(secret);
  store.lifecycle =
    options.lifecycleDays === undefined ? undefined : lifecycleOf(options.lifecycleDays);
  const origin = await store.listen();
  const writeCredentials = credentialWriter(folder);
  const custody = await startCustody({
    credentialsFile: writeCredentials([storeEntry('media_store', secret)]),
    destinations: [{ key: 'media_store', origin, post: false }],
  });
  return {
    custody,
    origin,
    secret,
    seen: store.seen,
    objects: store.objects,
    get lifecycle() {
      return store.lifecycle;
    },
    set lifecycle(value) {
      store.lifecycle = value;
    },
    get location() {
      return store.location;
    },
    set location(value) {
      store.location = value;
    },
    answerNext: (when, crafted) => store.answerNext(when, crafted),
    hold: () => store.hold(),
    sendSigned,
    writeCredentials,
    close: async () => {
      await custody.stop();
      await store.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
