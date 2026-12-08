// SPDX-License-Identifier: AGPL-3.0-only
//
// The world #1999 PR 1's sign-in proofs share (#2717): the real API with the
// three session routes (`/api/session/business`, `/factor`, `/abandon`), the
// real verifier over signed test tokens, the real sign-in role on the
// database's owner connection (as the local server takes it), and a stand-in
// sign-in provider on a loopback port for the factor and sign-out calls. Each
// file opens its own; the hooks are called at module level under its skip.

import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { createApi } from '../../apps/api/app.ts';
import type { SecuritySignal } from '../../apps/api/alerts/detect.ts';
import { createGoTrueFactors } from '../../apps/api/auth/factors.ts';
import { createSupabaseVerifier } from '../../apps/api/auth/supabase.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type {
  AdminConnection,
  Database,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  ACCEPTANCE_ISSUER,
  createWorld,
  personPath,
  serverUrl,
  type World,
} from '../acceptance/world.ts';
import { signBearer, testSignIn } from '../support/sign-in.ts';
import { gotrueQrSvg } from './gotrue-qr-svg.ts';
import {
  insertActor,
  insertLogin,
  insertMapping,
  insertMembership,
  insertPerson,
} from '../identity/fixture.ts';

export const now = (): number => Math.floor(Date.now() / 1000);

export type Reply = (request: IncomingMessage, response: ServerResponse) => void;

export const json =
  (status: number, value: unknown): Reply =>
  (_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };

const signedOut: Reply = (_request, response) => {
  response.writeHead(204);
  response.end();
};

/** The stand-in provider's good answers: sign-out, and one authenticator factor. */
export const GOOD: Readonly<Record<string, Reply>> = {
  'POST /logout?scope=local': signedOut,
  'POST /logout?scope=others': signedOut,
  'POST /factors': json(200, {
    id: 'factor-one',
    type: 'totp',
    totp: { qr_code: gotrueQrSvg(2000), secret: 'S', uri: 'otpauth://totp/x' },
  }),
  'POST /factors/factor-one/challenge': json(200, { id: 'challenge-one', type: 'totp' }),
  'POST /factors/factor-one/verify': json(200, {
    access_token: 'aal2-access-token',
    refresh_token: 'refresh-token',
    expires_in: 3600,
  }),
};

/**
 * The factor verify as GoTrue answers it: the presented password token's own
 * claims, session id included, signed again at aal2 with the code's time.
 */
export const UPGRADING: Reply = (request, response) => {
  const [, payload = ''] = (request.headers.authorization ?? '')
    .replace(/^Bearer /u, '')
    .split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    readonly amr?: readonly unknown[];
  };
  const answer = async (): Promise<void> => {
    const token = await signBearer({
      ...claims,
      aal: 'aal2',
      amr: [...(claims.amr ?? []), { method: 'totp', timestamp: now() }],
    });
    json(200, { access_token: token, refresh_token: 'refresh-token', expires_in: 3600 })(
      request,
      response,
    );
  };
  void answer();
};

export interface Seen {
  readonly route: string;
  readonly authorization: string | undefined;
}

export let world: World;
export let api: ReturnType<typeof createApi>;
let provider: Server;
let replies: Record<string, Reply> = { ...GOOD };
export let seen: Seen[] = [];
export const signals: SecuritySignal[] = [];

/** The provider's next answers, per route, until the case ends. */
export function answerWith(next: Record<string, Reply>): void {
  replies = { ...GOOD, ...next };
}

/** The sign-in route's own headers, as the page sends them. */
export const OWN_PAGES: Readonly<Record<string, string>> = {
  'x-ops-astro-csrf': '1',
  'sec-fetch-site': 'same-origin',
  'content-type': 'application/json',
};

/** A bearer for one provider session, signed as GoTrue signs it. */
export const tokenFor = async (
  subject: string,
  /** `null` signs a token with no session claim. */
  sessionId: string | null = randomUUID(),
  options: { readonly aal?: 'aal1' | 'aal2'; readonly totp?: number; readonly extra?: object } = {},
): Promise<string> =>
  await signBearer({
    sub: subject,
    aud: 'authenticated',
    iss: ACCEPTANCE_ISSUER,
    exp: now() + 600,
    aal: options.aal ?? 'aal1',
    ...(sessionId === null ? {} : { session_id: sessionId }),
    amr: [
      { method: 'password', timestamp: now() + 1 },
      ...(options.totp === undefined ? [] : [{ method: 'totp', timestamp: options.totp }]),
    ],
    ...options.extra,
  });

export interface Posted {
  readonly status: number;
  readonly text: string;
  readonly body: Record<string, unknown>;
  readonly setCookie: string | null;
}

/** One POST to a session route, as the page sends it unless `headers` say otherwise. */
export async function post(
  route: 'business' | 'factor' | 'abandon',
  token: string | undefined,
  body: unknown = {},
  headers: Readonly<Record<string, string>> = OWN_PAGES,
  path = '',
  via: ReturnType<typeof createApi> = api,
): Promise<Posted> {
  const response = await via.fetch(
    new Request(`http://api.test/api/session/${route}${path}`, {
      method: 'POST',
      headers: {
        ...headers,
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
  } catch {
    parsed = { raw: text };
  }
  return {
    status: response.status,
    text,
    body: parsed,
    setCookie: response.headers.get('set-cookie'),
  };
}

/** Whether the provider session is ended installation-wide (0061). */
export async function ended(sessionId: string): Promise<boolean> {
  const rows = await world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from ops.ended_provider_sessions where session_id = $1::uuid',
    [sessionId],
  );
  return (rows[0]?.n ?? 0) > 0;
}

/** A read the door serves to whoever it admits: the caller's own capabilities. */
export async function served(token: string, key = 'alpha'): Promise<number> {
  const response = await api.fetch(
    new Request(`http://api.test${personPath(key, '/session/capabilities')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: '{}',
    }),
  );
  return response.status;
}

/** The refusals login resolution answers at the door, before any grant is read. */
const ADMISSION_REFUSALS: ReadonlySet<unknown> = new Set([
  'AUTH_UNKNOWN_LOGIN',
  'AUTH_NO_MEMBERSHIP',
  'AUTH_ACCESS_ENDED',
  'ACTOR_INACTIVE',
  'AUTH_SECOND_FACTOR_REQUIRED',
  'AUTH_SESSION_EXPIRED',
]);

/** Whether the door admits `token` to `key`: a grant refused after admission still counts. */
export async function doorAdmits(token: string, key = 'alpha'): Promise<boolean> {
  const response = await api.fetch(
    new Request(`http://api.test${personPath(key, '/session/capabilities')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: '{}',
    }),
  );
  if (response.ok) return true;
  const body = (await response.json()) as { readonly code?: unknown };
  return !ADMISSION_REFUSALS.has(body.code);
}

/**
 * A factor change ends every session of the login whose first sign-in is
 * within a minute of it (0063, `SIGN_IN_CLOCK_SKEW_SECONDS`). Moves the
 * subject's endings five minutes back, as if the change were made then, so a
 * sign-in made now is a later one.
 */
export async function endingsBackdated(subject: string): Promise<void> {
  await world.db.admin.execute(
    `update ops.ended_subject_sessions set ended_before = ended_before - interval '5 minutes'
      where subject_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')`,
    [subject],
  );
}

/** A person of `key` with a membership, an actor, a login and its mapping, under `subject`. */
export async function memberIn(
  key: 'alpha' | 'bravo',
  subject: string,
): Promise<{
  readonly personId: string;
  readonly actorId: string;
  readonly loginId: string;
}> {
  const businessId = key === 'alpha' ? world.alpha : world.bravo;
  return await world.db.app.withBusiness(businessId, async (tx) => {
    const personId = await insertPerson(tx, `p-${randomUUID().slice(0, 8)}`);
    const actorId = await insertActor(tx, personId);
    await insertMembership(tx, personId);
    const loginId = await insertLogin(tx, subject);
    await insertMapping(tx, loginId, personId, actorId);
    return { personId, actorId, loginId };
  });
}

/** The API under test, over `signInLookup` (the owner connection unless a case hands its own). */
export function build(
  signInLookup: Pick<AdminConnection, 'transaction'> | undefined,
  database: Database = world.db.app,
): ReturnType<typeof createApi> {
  return createApi({
    database,
    verify: createSupabaseVerifier(testSignIn(ACCEPTANCE_ISSUER)),
    resolveBusiness: async (key: string) =>
      await Promise.resolve({ alpha: world.alpha, bravo: world.bravo }[key]),
    executeCommand,
    executeRead,
    executeAgentCommand,
    factors: createGoTrueFactors({
      baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
      timeoutMs: 300,
    }),
    observe: (signal) => signals.push(signal),
    ...(signInLookup === undefined ? {} : { signInLookup }),
  });
}

export function useSignInWorld(name: string): void {
  beforeAll(async () => {
    if (serverUrl === undefined) return;
    world = await createWorld(name);
    provider = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        const route = `${request.method} ${request.url}`;
        seen.push({ route, authorization: request.headers.authorization });
        const found = new Map(Object.entries(replies)).get(route);
        (typeof found === 'function' ? found : json(404, { msg: 'no such route' }))(
          request,
          response,
        );
      });
    });
    await new Promise<void>((resolve) => {
      provider.listen(0, '127.0.0.1', resolve);
    });
    api = build(world.db.admin);
  }, 60_000);
  afterEach(() => {
    replies = { ...GOOD };
    seen = [];
    signals.length = 0;
  });
  afterAll(async () => {
    if (serverUrl === undefined) return;
    provider?.closeAllConnections();
    await new Promise<void>((resolve) => {
      provider?.close(() => resolve());
    });
    await world?.close();
  });
}
