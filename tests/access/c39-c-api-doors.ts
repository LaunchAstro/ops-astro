// SPDX-License-Identifier: AGPL-3.0-only
//
// The real API for the client-login cases, composed as the server composes
// it (its verifier over tokens signed as the provider signs them, the
// executors, and the sign-in route on the sign-in login), over a stand-in
// sign-in provider on a loopback port for the sign-out it is sent. Each file
// that asks for it opens its own.

import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll } from 'vitest';
import { createApi } from '../../apps/api/app.ts';
import { createGoTrueFactors } from '../../apps/api/auth/factors.ts';
import { createSupabaseVerifier } from '../../apps/api/auth/supabase.ts';
import { executeAgentCommand } from '../../packages/core-commands/src/commands/agent-envelope.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { Member } from '../commands/fixture.ts';
import { GOOD } from '../api/sign-in-provider.ts';
import { signBearer, TEST_ISSUER, testSignIn } from '../support/sign-in.ts';
import { w } from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';

/** The real API, as the server composes it, over a stand-in sign-in provider. */
const served = {} as { api: ReturnType<typeof createApi>; provider: Server };

/** The API and its provider stand-in, up for the file and closed after it. */
export function useApiDoors(): void {
  beforeAll(async () => {
    served.provider = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        // The reply is chosen by comparing the request line with each known route, so the
        // request never names what is called.
        const route = `${request.method} ${request.url}`;
        const found = Object.entries(GOOD).find(([known]) => known === route)?.[1];
        if (found === undefined) {
          response.writeHead(404);
          response.end();
          return;
        }
        found(request, response);
      });
    });
    await new Promise<void>((resolve) => {
      served.provider.listen(0, '127.0.0.1', resolve);
    });
    served.api = createApi({
      database: w.db.app,
      verify: createSupabaseVerifier(testSignIn(TEST_ISSUER)),
      resolveBusiness: async (key: string) =>
        await Promise.resolve(
          new Map([
            ['alpha', w.alpha],
            ['bravo', w.bravo],
          ]).get(key),
        ),
      executeCommand,
      executeRead,
      executeAgentCommand,
      factors: createGoTrueFactors({
        baseUrl: `http://127.0.0.1:${String((served.provider.address() as AddressInfo).port)}`,
        timeoutMs: 300,
      }),
      signInLookup: w.db.admin,
    });
  }, 60_000);
  afterAll(async () => {
    served.provider?.closeAllConnections();
    await new Promise<void>((resolve) => {
      served.provider?.close(() => resolve());
    });
  });
}

/** A bearer for a new provider session of the login, signed as the provider signs one. */
export async function bearerOf(login: Member, sessionId: string = randomUUID()): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return await signBearer({
    sub: login.presented.subject,
    aud: 'authenticated',
    iss: TEST_ISSUER,
    exp: now + 600,
    aal: 'aal1',
    session_id: sessionId,
    amr: [{ method: 'password', timestamp: now }],
  });
}

/** One POST through the API: its status and the body's code, or `applied` on a 2xx. */
export async function posted(
  path: string,
  token: string,
  body: Readonly<Record<string, unknown>>,
  headers: Readonly<Record<string, string>> = {},
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await served.api.fetch(
    new Request(`http://api.test${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
  };
}

export const answerOf = (reply: { status: number; body: Record<string, unknown> }): string =>
  reply.status < 300 ? 'applied' : String(reply.body['code']);

/** The sign-in route's first step, as the sign-in page sends it with a fresh password token. */
export async function signIn(
  login: Member,
): Promise<{ readonly answer: string; readonly key: unknown; readonly ended: boolean }> {
  const sessionId = randomUUID();
  const reply = await posted(
    '/api/session/business',
    await bearerOf(login, sessionId),
    {},
    {
      'x-ops-astro-csrf': '1',
      'sec-fetch-site': 'same-origin',
    },
  );
  const ended = await one<{ n: number }>(
    'select count(*)::int as n from ops.ended_provider_sessions where session_id = $1::uuid',
    [sessionId],
  );
  return {
    answer: reply.status < 300 ? String(reply.body['answer']) : String(reply.body['code']),
    key: reply.body['key'],
    ended: ended.n > 0,
  };
}
