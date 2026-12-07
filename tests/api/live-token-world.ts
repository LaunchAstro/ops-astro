// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 2: the function, configured as hosted with the live Realtime
// settings, and two businesses to ask it from. Business alpha has a member
// who reads the whole business and chats, a person who reads one client's
// tasks (`pat`), a person granted one task (`rita`), two clients' tasks and a
// conversation; business bravo has a member of its own (`bea`). Made-up names,
// disposable databases only.

import {
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
  type JsonWebKey as Jwk,
} from 'node:crypto';
import { createFunctionHandler } from '../../apps/api/function.ts';
import type { BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { Client, loginIn } from '../db/backup-identity.fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { serveTestKeySet, TEST_KEY_SET, type ServedKeySet } from '../support/sign-in.ts';
import { createApiFixture, ISSUER, type ApiFixture } from './fixture.ts';

export const LIVE_KEY_ID: string = `ops-live-test-${randomUUID().slice(0, 8)}`;
export const REALTIME_URL: string = 'wss://realtime.example.test/realtime/v1';
export const PUBLISHABLE_KEY: string = 'sb_publishable_example';
export const HOST: string = 'ops.example.test';

/** The live key: its private JWK as the setting holds it, and its public half as Supabase would publish it. */
export function liveKey(): {
  readonly setting: string;
  readonly d: string;
  readonly publicJwk: Jwk;
} {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  return {
    setting: JSON.stringify(jwk),
    d: String(jwk.d),
    publicJwk: {
      ...publicKey.export({ format: 'jwk' }),
      kid: LIVE_KEY_ID,
      alg: 'ES256',
      use: 'sig',
    },
  };
}

export type Settings = Readonly<Record<string, string>>;

export interface Minted {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly cacheControl: string | null;
  readonly text: string;
}

export interface TokenWorld {
  readonly fixture: ApiFixture;
  readonly alpha: BusinessId;
  readonly bravo: BusinessId;
  readonly member: Member;
  readonly pat: Member;
  readonly rita: Member;
  readonly bea: Member;
  readonly clients: readonly [string, string];
  readonly tasks: readonly [string, string];
  readonly conversation: string;
  /** The chat grant `member` holds, for a case that takes it away. */
  readonly memberChat: string;
  /** The party grant `pat` holds. */
  readonly patParty: string;
  readonly key: ReturnType<typeof liveKey>;
  /** The deployment's settings, the two live ones included unless `over` blanks them. */
  settings(over?: Settings): Settings;
  /** The key set served: the sign-in key, and the live key's public half beside it (switch-on step 1). */
  readonly keySet: ServedKeySet;
  drop(): Promise<void>;
}

async function taskTypeOf(fixture: ApiFixture, business: string): Promise<string> {
  const [row] = await fixture.db.admin.execute<{ id: string }>(
    `select id from public.record_types where business_id = $1 and key = 'task'`,
    [business],
  );
  return String(row?.id);
}

async function insertTask(fixture: ApiFixture, business: string, client: string): Promise<string> {
  const id = randomUUID();
  await fixture.db.app.withBusiness(business, async (tx) => {
    await tx.query(
      `insert into public.records (business_id, id, record_type_id, data) values ($1, $2, $3, $4)`,
      [business, id, await taskTypeOf(fixture, business), { title: 'made-up task', client }],
    );
  });
  return id;
}

// eslint-disable-next-line max-lines-per-function -- one world, built in order
export async function createTokenWorld(part: string): Promise<TokenWorld> {
  const fixture = await createApiFixture(part);
  const alpha = fixture.business;
  const { member } = fixture;
  const bravo = (await insertBusiness(fixture.db.app, 'bravo')) as BusinessId;
  await installSpine(fixture.db.app, bravo);
  const bea = await enrol(fixture.db.app, bravo, 'bea');
  const pat = await enrol(fixture.db.app, alpha, 'pat');
  const rita = await enrol(fixture.db.app, alpha, 'rita');
  const clients: [string, string] = [randomUUID(), randomUUID()];
  const tasks: [string, string] = [
    await insertTask(fixture, alpha, clients[0]),
    await insertTask(fixture, alpha, clients[1]),
  ];
  let memberChat = '';
  let patParty = '';
  const conversation = randomUUID();
  await fixture.db.app.withBusiness(bravo, async (tx) => {
    await grantTo(tx, bea, 'read');
  });
  await fixture.db.app.withBusiness(alpha, async (tx) => {
    memberChat = await grantTo(
      tx,
      member,
      'comment',
      { kind: 'business', id: null },
      false,
      'chat',
    );
    patParty = await grantTo(tx, pat, 'read', { kind: 'party', id: clients[0] });
    await grantTo(tx, rita, 'read', { kind: 'record', id: tasks[1] });
    const [chat] = await tx.query<{ id: string }>(
      `select id from public.record_types where business_id = $1 and key = 'team_conversation'`,
      [alpha],
    );
    await tx.query(
      `insert into public.records (business_id, id, record_type_id, data) values ($1, $2, $3, $4)`,
      [alpha, conversation, chat?.id, { title: 'made-up chat' }],
    );
    for (const person of [member, pat]) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction's statements, in order
      await tx.query(
        `insert into public.team_conversation_members (business_id, conversation_id, person_id)
         values ($1, $2, $3)`,
        [alpha, conversation, person.personId],
      );
    }
  });
  const key = liveKey();
  const keySet = await serveTestKeySet({ keys: [...TEST_KEY_SET.keys, key.publicJwk] });
  const lookup = await loginIn(fixture.db, 'ops_astro_lookup', `lt${part.slice(-4)}`);
  const credentialKey = `test/live-token@${part}`;
  const base: Settings = {
    ...fixture.environment,
    DATABASE_URL: fixture.db.appUrl,
    DATABASE_LOOKUP_URL: lookup.url,
    GOTRUE_URL: ISSUER,
    SUPABASE_KEY_SET_URL: keySet.url,
    SERVED_HOST: HOST,
    DELEGATION_CREDENTIAL_KEY_ID: credentialKey,
    DELEGATION_CREDENTIAL_KEYS: `${credentialKey}:${randomBytes(32).toString('base64url')}`,
    SUPABASE_REALTIME_URL: REALTIME_URL,
    SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    LIVE_REALTIME_KEY_ID: LIVE_KEY_ID,
    LIVE_REALTIME_SIGNING_KEY: key.setting,
  };
  return {
    fixture,
    alpha,
    bravo,
    member,
    pat,
    rita,
    bea,
    clients,
    tasks,
    conversation,
    memberChat,
    patParty,
    key,
    keySet,
    settings: (over = {}) =>
      Object.fromEntries(Object.entries({ ...base, ...over }).filter(([, value]) => value !== '')),
    async drop() {
      await keySet.close();
      await fixture.drop();
      const cleanup = new Client(databaseUrlFromEnvironment() ?? '');
      await cleanup.query(`drop role if exists "${lookup.name}"`).finally(() => cleanup.end());
    },
  };
}

/** The function's request handler for these settings. */
export const handlerOf = (settings: Settings): ((request: Request) => Promise<Response>) =>
  createFunctionHandler(settings);

/** A POST to the mint route of business `key`, with `headers` for the sign-in. */
export async function mint(
  handle: (request: Request) => Promise<Response>,
  headers: Record<string, string>,
  topics: readonly string[],
  key = 'alpha',
): Promise<Minted> {
  const response = await handle(
    new Request(`https://${HOST}/api/b/${key}/live/realtime`, {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ topics }),
    }),
  );
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return {
    status: response.status,
    body,
    cacheControl: response.headers.get('cache-control'),
    text,
  };
}

export interface LiveClaims {
  readonly iss: string;
  readonly aud: string;
  readonly role: string;
  readonly sub: string;
  readonly iat: number;
  readonly exp: number;
  readonly ops_live: { readonly b: string; readonly t: readonly string[] };
  readonly [other: string]: unknown;
}

const part64 = (text: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Record<string, unknown>;

/** The token's header and claims, after checking its ES256 signature against the live key's public half. */
export function opened(
  token: string,
  publicJwk: Jwk,
): {
  readonly header: Record<string, unknown>;
  readonly claims: LiveClaims;
  readonly signed: boolean;
} {
  const [head = '', body = '', signature = ''] = token.split('.');
  const signed = verify(
    'sha256',
    Buffer.from(`${head}.${body}`),
    { key: createPublicKey({ key: publicJwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  return { header: part64(head), claims: part64(body) as unknown as LiveClaims, signed };
}

/** A channel topic of business `business`, as the token lists it. */
export const channel = (business: string, ...parts: string[]): string =>
  ['live', business, ...parts].join(':');
