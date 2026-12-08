// SPDX-License-Identifier: AGPL-3.0-only
//
// A stand-in for the login provider's admin users route on loopback, as the
// real adapter (`apps/api/auth/logins.ts`, `createUser`) calls it: a make
// under our id answers the user, an address already held by another id
// answers GoTrue's 422 `email_exists`, and a read of an id it does not hold
// answers 404 `user_not_found`. It keeps its users, so a case can say who
// holds an address, and every path it was asked.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';
import type { LoginProvider } from '../../packages/core-commands/src/index.ts';

export interface StandInUsers {
  readonly origin: string;
  /** Address to id, as the provider holds them. */
  readonly users: Map<string, string>;
  readonly asked: string[];
  /** The real adapter, pointed here. */
  readonly provider: LoginProvider;
  close(): Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  const text = Buffer.concat(parts).toString('utf8');
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
}

function answer(
  users: Map<string, string>,
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  if (method === 'POST' && path === '/admin/users') {
    const email = String(body['email']).toLowerCase();
    const id = String(body['id']);
    const holder = users.get(email);
    if (holder !== undefined && holder !== id)
      return [422, { code: 422, error_code: 'email_exists', msg: 'already registered' }] as const;
    users.set(email, id);
    return [200, { id, email }] as const;
  }
  const id = /^\/admin\/users\/([^/]+)$/u.exec(path)?.[1];
  const email = [...users].find(([, held]) => held === id)?.[0];
  if (method === 'GET' && email !== undefined) return [200, { id, email }] as const;
  return [404, { code: 404, error_code: 'user_not_found', msg: 'User not found' }] as const;
}

export async function startUsersStandIn(): Promise<StandInUsers> {
  const users = new Map<string, string>();
  const asked: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async (): Promise<void> => {
      const path = (request.url ?? '').replace(/^\/auth\/v1/u, '');
      const method = request.method ?? '';
      asked.push(`${method} ${path}`);
      const [status, said] = answer(users, method, path, await bodyOf(request));
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(said));
    })();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const provider = createGoTrueLogins({
    baseUrl: `${origin}/auth/v1`,
    adminKey: async () => await Promise.resolve('stand-in-admin-key'),
  });
  return {
    origin,
    users,
    asked,
    provider,
    close: async () =>
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
