// SPDX-License-Identifier: AGPL-3.0-only
//
// The world the session-renewal proofs share: the real API with the renewal
// switched on, the real verifiers over signed test tokens, and the provider's
// refresh grant stood in by a function that rotates as GoTrue does (each
// refresh token answers once, with the session's claims signed again and a
// new refresh token). The test chooses when the provider answers and what.
// Each file opens its own; the hooks are called at module level under its skip.

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { createApi } from '../../apps/api/app.ts';
import type { RenewalOptions } from '../../apps/api/auth/renewal-custody.ts';
import { RENEW_PATH } from '../../apps/api/auth/renewal.ts';
import {
  cookieNameFor,
  renewableCookieNameFor,
  renewableIdOf,
  SESSION_COOKIE_OPTIONS,
  sessionIdOf,
} from '../../apps/api/auth/session.ts';
import { createSupabaseVerifiers } from '../../apps/api/auth/supabase.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { adopt } from '../../packages/core-records/src/identity/renewals.ts';
import type { BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import { CSRF_HEADER, SESSION_HEADER, SESSION_PATH } from '../../packages/core-wire/src/index.ts';
import { enrolCaller } from '../acceptance/cast.ts';
import {
  ACCEPTANCE_ISSUER,
  createWorld,
  personPath,
  serverUrl,
  type World,
} from '../acceptance/world.ts';
import { signBearer, testSignIn } from '../support/sign-in.ts';
import { claimsFor, factors, issueRefresh, refresh, resetProvider } from './renewal-provider.ts';

export {
  asked,
  claimsFor,
  factorCalls,
  issueRefresh,
  mintFor,
  now,
  provideWith,
  rotateAtProvider,
} from './renewal-provider.ts';

export let world: World;
export let api: ReturnType<typeof createApi>;

/** The renewal the API is built with: the real renewal verifier, the stand-in refresh grant. */
export let renewal: RenewalOptions;

/** A member of alpha, with no grants: the door and the session reads are all the cases ask. */
export async function memberOf(): Promise<{ readonly subject: string; readonly personId: string }> {
  const caller = await enrolCaller(world.db, world.alpha, 'alpha', 'renewer', {
    membership: true,
    actions: [],
    collections: [],
  });
  return { subject: caller.subject, personId: caller.personId ?? '' };
}

/** A member of alpha's subject (`memberOf`). */
export const member = async (): Promise<string> => (await memberOf()).subject;

export interface Session {
  readonly subject: string;
  readonly sessionId: string;
  readonly claims: Readonly<Record<string, unknown>>;
  /** The token the renewable cookie holds. */
  readonly token: string;
}

/**
 * A session the page has adopted for renewal, as the trade leaves it: its
 * refresh token kept, the cookie's token current, the latest input now. Made
 * through `adopt` itself, so a session first signed in more than 12 hours ago
 * (which the trade's own bearer check would refuse) can stand in for one
 * adopted long ago and in use since.
 */
export async function adopted(
  options: Parameters<typeof claimsFor>[1] & { readonly subject?: string } = {},
): Promise<Session> {
  const subject = options.subject ?? (await member());
  const claims = claimsFor(subject, options);
  const token = await signBearer({ ...claims });
  const sessionId = String(claims['session_id']);
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await adopt(tx, sessionId, subject, token, issueRefresh(claims));
  });
  return { subject, sessionId, claims, token };
}

export const OWN_PAGES: Readonly<Record<string, string>> = {
  [CSRF_HEADER]: '1',
  'sec-fetch-site': 'same-origin',
  'content-type': 'application/json',
};

export interface Answered {
  readonly status: number;
  readonly code: string;
  readonly text: string;
  readonly body: Record<string, unknown>;
  readonly setCookies: readonly string[];
}

async function answered(response: Response): Promise<Answered> {
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
  } catch {
    body = { raw: text };
  }
  const code = body['refused'] === true ? String(body['code']) : 'ok';
  return { status: response.status, code, text, body, setCookies: response.headers.getSetCookie() };
}

/** The headers a tab sends with its cookie: the cookie, its name in the session header, CSRF. */
export function cookieHeaders(
  token: string,
  kind: 'renewable' | 'ordinary' = 'renewable',
): Record<string, string> {
  const id = kind === 'renewable' ? (renewableIdOf(token) ?? '') : sessionIdOf(token);
  const name = kind === 'renewable' ? renewableCookieNameFor(id) : cookieNameFor(id);
  return { ...OWN_PAGES, cookie: `${name}=${token}`, [SESSION_HEADER]: id };
}

/** POST `path` with `headers` and `body`, through `via`. */
export async function send(
  path: string,
  headers: Readonly<Record<string, string>>,
  body?: unknown,
  via: ReturnType<typeof createApi> = api,
): Promise<Answered> {
  // A browser sends the session cookies only under their path: nothing here
  // may prove a route with a cookie no browser would send it.
  if ('cookie' in headers && !path.startsWith(SESSION_COOKIE_OPTIONS.path)) {
    throw new Error(`a browser sends no session cookie to ${path}`);
  }
  return await answered(
    await via.fetch(
      new Request(`http://api.test${path}`, {
        method: 'POST',
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    ),
  );
}

/** The trade: the page's bearer for its cookie, with the body it sends. */
export async function trade(token: string, body?: unknown): Promise<Answered> {
  return await send(SESSION_PATH, { ...OWN_PAGES, authorization: `Bearer ${token}` }, body);
}

/** A read the door serves to whoever it admits, carried by the tab's cookie alone. */
export async function read(
  token: string,
  kind: 'renewable' | 'ordinary' = 'renewable',
): Promise<Answered> {
  return await send(personPath('alpha', '/session/capabilities'), cookieHeaders(token, kind), {});
}

/** The refusals the door answers before any grant is read. */
const ADMISSION_REFUSALS: ReadonlySet<string> = new Set([
  'AUTH_UNKNOWN_LOGIN',
  'AUTH_NO_MEMBERSHIP',
  'AUTH_ACCESS_ENDED',
  'ACTOR_INACTIVE',
  'AUTH_SECOND_FACTOR_REQUIRED',
  'AUTH_SESSION_EXPIRED',
  'AUTH_SESSION_MISMATCH',
  'AUTH_CROSS_SITE',
]);

/**
 * Whether the door admits the tab's cookie: `ok`, or the admission refusal's
 * code. A read the grants then refuse (these members hold none) was admitted.
 */
export const servedTo = async (token: string): Promise<string> => {
  const { code } = await read(token);
  return ADMISSION_REFUSALS.has(code) ? code : 'ok';
};

/** The renewal, carried by the tab's renewable cookie. */
export async function renew(token: string, body: unknown = {}): Promise<Answered> {
  return await send(personPath('alpha', RENEW_PATH), cookieHeaders(token), body);
}

/** The renewable cookie given back at sign-out, carried by the tab's renewable cookie. */
export async function giveBack(token: string): Promise<Answered> {
  return await send(personPath('alpha', '/account/sessions/renew/end'), cookieHeaders(token), {});
}

/** The renewable cookie's new token out of an answer's `Set-Cookie`, if it set one. */
export function renewedToken(answer: Answered): string | undefined {
  const set = answer.setCookies.find((header) => header.startsWith('ops-astro-session-r-'));
  const value = set?.split(';')[0]?.split('=').slice(1).join('=');
  return value === undefined || value === '' ? undefined : value;
}

/** The session's kept row, as the database holds it, or undefined. */
export async function rowOf(sessionId: string): Promise<
  | {
      readonly adopted: boolean;
      readonly refresh_token: string;
      readonly current_digest: string;
      readonly previous_digest: string | null;
      readonly idle_ends_at: number;
    }
  | undefined
> {
  const [row] = await world.db.admin.execute<{
    readonly adopted: boolean;
    readonly refresh_token: string;
    readonly current_digest: string;
    readonly previous_digest: string | null;
    readonly idle_ends_at: number;
  }>(
    `select adopted, refresh_token, current_digest, previous_digest,
            extract(epoch from active_at + interval '8 hours')::float8 as idle_ends_at
       from ops.session_renewals where session_id = $1::uuid`,
    [sessionId],
  );
  return row;
}

/** The session's latest input put `seconds` back, as if nobody had used it since. */
export async function idleFor(sessionId: string, seconds: number): Promise<void> {
  await world.db.admin.execute(
    `update ops.session_renewals set active_at = clock_timestamp() - make_interval(secs => $2)
      where session_id = $1::uuid`,
    [sessionId, seconds],
  );
}

/** Whether the provider session is ended installation-wide (0061). */
export async function ended(sessionId: string): Promise<boolean> {
  const rows = await world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from ops.ended_provider_sessions where session_id = $1::uuid',
    [sessionId],
  );
  return (rows[0]?.n ?? 0) > 0;
}

/** The API under test, with the renewal over the stand-in refresh grant. */
export function build(): ReturnType<typeof createApi> {
  const verifiers = createSupabaseVerifiers(testSignIn(ACCEPTANCE_ISSUER));
  renewal = { verify: verifiers.renewal, refresh };
  return createApi({
    database: world.db.app,
    verify: verifiers.verify,
    resolveBusiness: async (key: string) =>
      await Promise.resolve({ alpha: world.alpha, bravo: world.bravo }[key]),
    executeCommand,
    executeRead,
    executeAgentCommand,
    factors,
    renewal,
  });
}

/** Run a command as ada, alpha's owner (`access.end`, for one). */
export async function asOwner(
  command: 'access.end',
  fields: Record<string, unknown>,
): Promise<unknown> {
  return await executeCommand(world.db.app, world.alpha as BusinessId, world.ada.presented, 'api', {
    command,
    operationId: `renewal-${randomUUID()}`,
    ...fields,
  });
}

export function useRenewalWorld(name: string): void {
  beforeAll(async () => {
    if (serverUrl === undefined) return;
    world = await createWorld(name);
    api = build();
  }, 60_000);
  afterEach(() => {
    resetProvider();
  });
  afterAll(async () => {
    if (serverUrl === undefined) return;
    await world?.close();
  });
}
