// SPDX-License-Identifier: AGPL-3.0-only
//
// `POST /api/password/set` mounted for the first-password cases: custody
// holding a made-up service key for a stand-in of the provider's admin
// update on loopback, a broker cataloguing `auth.update_user_password`, and
// every request the stand-in heard, for the cases that prove it was asked
// once or never.

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll } from 'vitest';
import { mountPasswordSet, PASSWORD_SET_PATH } from '../../apps/api/password-set.ts';
import type { Admit, Custody } from '../../packages/core-custody/src/index.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { brokerFor } from '../api/c40-password-set-broker.ts';
import { noDatabase, w } from './c39-c-world.ts';

const PASSWORD = 'a made-up first password 7d2e';

/** Every request the provider's stand-in heard. */
const seen: { route: string; body: string }[] = [];
let provider: Server | undefined;
let custody: Custody | undefined;
let folder = '';
let route: Hono | undefined;
/** The route's own connection, so a case holding the world's waits on locks, never on it. */
let routeDb: Database | undefined;
/** Run just before custody is asked to set a password, when a case sets it: the admission custody is handed. */
type Pause = (admit: Admit | undefined) => Promise<Admit | undefined>;
let beforeDispatch: Pause | undefined;

/** Run `hook` before the route's next asks of custody, until it is cleared by a call without one. */
export function onDispatch(hook?: Pause): void {
  beforeDispatch = hook;
}

/** Mount the route over the world's two businesses for this file. */
export function usePasswordRoute(): void {
  beforeAll(async () => {
    if (noDatabase) return;
    provider = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        seen.push({
          route: `${request.method} ${request.url}`,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        const id = (request.url ?? '').split('/').at(-1) ?? '';
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ id, email: 'x@example.test', aud: 'authenticated' }));
      });
    });
    await new Promise<void>((resolve) => {
      provider?.listen(0, '127.0.0.1', resolve);
    });
    folder = mkdtempSync(join(tmpdir(), 'first-password-'));
    const origin = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    const held = await brokerFor(origin, `servicekey-${randomBytes(18).toString('hex')}`, folder);
    custody = held.custody;
    const paused: Custody = {
      ...held.custody,
      dispatch: async (ref, request, onPiece, admit, handoff) => {
        const handed = beforeDispatch === undefined ? admit : await beforeDispatch(admit);
        return await held.custody.dispatch(ref, request, onPiece, handed, handoff);
      },
    };
    route = new Hono();
    routeDb = connect(w.db.appUrl);
    mountPasswordSet(route, routeDb, {
      businesses: async () => await Promise.resolve([w.alpha, w.bravo]),
      broker: { ...held.broker, custody: paused },
    });
  }, 60_000);

  afterAll(async () => {
    provider?.closeAllConnections();
    await new Promise<void>((resolve) => {
      if (provider === undefined) resolve();
      else provider.close(() => resolve());
    });
    await custody?.stop();
    await routeDb?.close();
    if (folder !== '') rmSync(folder, { recursive: true, force: true });
  });
}

/** The password page's request with `token`: the status and body it reads. */
export async function setWith(
  token: string,
): Promise<{ status: number | undefined; body: unknown }> {
  const answer = await route?.fetch(
    new Request(`http://api.test${PASSWORD_SET_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, password: PASSWORD }),
    }),
  );
  return { status: answer?.status, body: await answer?.json() };
}

/** The bodies the provider's admin update heard for `subject`. */
export const askedFor = (subject: string): readonly string[] =>
  seen.filter((one) => one.route.endsWith(`/${subject}`)).map((one) => one.body);

/** What a set carries to the provider: the password alone. */
export const SET_BODY: string = JSON.stringify({ password: PASSWORD });

/** Custody's own error output, for the token canaries. */
export const custodyStderr = (): string => custody?.stderr() ?? '';
