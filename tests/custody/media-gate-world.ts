// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate served in this process against the local S3-shaped store
// (`object-store-server.ts`), with made-up secrets planted, for the gate's
// cases. The gate's own settings refuse a store that is not HTTPS, so they are
// built here by hand; `the-media-gate-starts-only-with-its-own-settings.test.ts`
// holds what a real start takes. Every answer the gate gives is kept, for
// `leaks`.

import { randomBytes, randomUUID } from 'node:crypto';
import { createMediaGateClient } from '../../apps/api/media-gate-client.ts';
import { createMediaGateHandler } from '../../apps/media-gate/handler.ts';
import { sendByFetch } from '../../apps/media-gate/send.ts';
import type { GateSettings } from '../../apps/media-gate/settings.ts';
import type { ObjectCall } from '../../packages/core-custody/src/index.ts';
import type { ObjectSender } from '../../packages/core-custody/src/media-gate.ts';
import { BUCKET, KEY_ID, ObjectStore } from './object-store-server.ts';

export const ISSUER = 'https://project.example.test/auth/v1';
export const GATE_URL = 'https://project.example.test/functions/v1/media-gate';
export const callerSecret = (): string => randomBytes(32).toString('base64url');
export const gateKey = (business: string = randomUUID()): string =>
  [business, randomUUID(), randomUUID(), randomUUID()].join('/');

export type Caller = 'api' | 'scanner';

export interface Secrets {
  readonly api: string;
  readonly scanner: string;
  readonly store: string;
}

export interface Told {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
}

export interface GateWorld {
  readonly store: ObjectStore;
  readonly secrets: Secrets;
  readonly handle: (request: Request) => Promise<Response>;
  /** One request with this caller's secret, its body sent as given. */
  tell(caller: Caller, body: unknown): Promise<Told>;
  ask(
    caller: Caller,
    op: string,
    operands: Record<string, unknown>,
    budgetMs?: number,
  ): Promise<Told>;
  /** The app's own client over this gate, each request it sends counted. */
  readonly client: ObjectCall;
  readonly asked: () => number;
  /** How many answers were given, and which planted secrets are in any of them. */
  leaks(): { readonly answers: number; readonly found: readonly string[] };
  close(): Promise<void>;
}

export const post = (secret: string | undefined, body: BodyInit): Request =>
  new Request(GATE_URL, {
    method: 'POST',
    headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    body,
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit);

/** The settings of a gate that started, its store wherever a test has it. */
export const settingsOf = (
  secrets: Secrets,
  origin: string,
  bucket: string = BUCKET,
): GateSettings => ({
  apiSecret: secrets.api,
  scannerSecret: secrets.scanner,
  origin,
  credential: {
    ref: 'media',
    kind: 'cloud_credential',
    account: 'media',
    destination: 'media',
    header: 'authorization',
    scheme: 'sigv4',
    value: secrets.store,
    store: { bucket, region: 'auto', keyId: KEY_ID },
  },
});

const newSecrets = (): Secrets => ({
  api: callerSecret(),
  scanner: callerSecret(),
  store: `media-canary-${randomBytes(12).toString('hex')}`,
});

export async function openGateWorld(
  options: {
    readonly send?: ObjectSender;
    readonly bodyMs?: number;
    readonly bucket?: string;
  } = {},
): Promise<GateWorld> {
  const secrets = newSecrets();
  const store = new ObjectStore(secrets.store);
  const origin = await store.listen();
  const handle = createMediaGateHandler({
    settings: settingsOf(secrets, origin, options.bucket),
    send: options.send ?? sendByFetch(origin),
    ...(options.bodyMs === undefined ? {} : { bodyMs: options.bodyMs }),
  });
  const answers: string[] = [];
  const tell: GateWorld['tell'] = async (caller, body) => {
    const sent = typeof body === 'string' ? body : JSON.stringify(body);
    const response = await handle(post(secrets[caller], sent));
    const text = await response.text();
    answers.push(text);
    return { status: response.status, body: JSON.parse(text) as unknown, text };
  };
  let asked = 0;
  const client = createMediaGateClient(ISSUER, secrets.api, async (url, init) => {
    asked += 1;
    return await handle(new Request(url, init));
  });
  return {
    store,
    secrets,
    handle,
    tell,
    ask: async (caller, op, operands, budgetMs = 5_000) =>
      await tell(caller, { op, operands, budgetMs }),
    client,
    asked: () => asked,
    leaks: () => {
      const planted = [...Object.values(secrets), Buffer.from(secrets.store).toString('base64')];
      const found = planted.filter((secret) => answers.some((text) => text.includes(secret)));
      return { answers: answers.length, found };
    },
    close: async () => await store.close(),
  };
}
