// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- the walk keeps its steps in one place */
//
// The local owner check, on made-up data: a teammate invites an existing
// contact, one mock invitation goes out, the link is accepted on the
// enrolment route, the login's first password is set through the reset
// route, and the login, standing in no business as a member, reads its own
// questionnaire and nothing of the team's. Nothing yet owes the first
// password's link, so the reset token is minted here as the reset ask will
// mint one: 32 random bytes, kept as their SHA-256 alone.

import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mountPasswordSet, PASSWORD_SET_PATH } from '../../apps/api/password-set.ts';
import type { Custody } from '../../packages/core-custody/src/index.ts';
import { brokerFor } from '../api/c40-password-set-broker.ts';
import {
  c,
  codeOf,
  enrol,
  invitedLogin,
  noDatabase,
  placed,
  readAs,
  signedIn,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';

useClientLoginWorld();

const PASSWORD = 'a made-up first password 41c9';

/** The provider's admin update of one user, answered as it answers; every request kept. */
const seen: { route: string; body: string }[] = [];
let provider: Server | undefined;
let custody: Custody | undefined;
let folder = '';
let reset: Hono | undefined;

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
  folder = mkdtempSync(join(tmpdir(), 'c39c-enrol-'));
  const origin = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const held = await brokerFor(origin, `servicekey-${randomBytes(18).toString('hex')}`, folder);
  custody = held.custody;
  reset = new Hono();
  mountPasswordSet(reset, w.db.app, {
    businesses: async () => await Promise.resolve([w.alpha, w.bravo]),
    broker: held.broker,
  });
}, 60_000);

afterAll(async () => {
  provider?.closeAllConnections();
  await new Promise<void>((resolve) => {
    if (provider === undefined) resolve();
    else provider.close(() => resolve());
  });
  await custody?.stop();
  if (folder !== '') rmSync(folder, { recursive: true, force: true });
});

/** A first-password token for the login of `subject`, minted as the reset ask mints one. */
async function mintFirstPassword(business: string, subject: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await w.db.app.withBusiness(business, async (tx) => {
    await tx.query(
      `insert into password_reset_tokens (business_id, id, login_id, token_hash, expires_at)
       select $1, gen_random_uuid(), l.id, $3, now() + interval '30 minutes'
         from logins l where l.business_id = $1 and l.subject = $2`,
      [business, subject, createHash('sha256').update(token).digest('hex')],
    );
  });
  return token;
}

describe.skipIf(noDatabase)('the local owner check of a client login', () => {
  it('invites a contact, sends one mock invitation, sets its first password, and reads only its questionnaire', async () => {
    const at = await placed();
    const neighbour = await placed();
    const before = w.provider.outbox.length;
    const { invitationId, token } = await invitedLogin(at);
    expect(w.provider.outbox.length - before).toBe(1);

    expect(await enrol(token)).toStrictEqual({
      status: 200,
      body: { accepted: true, for: 'client' },
    });
    expect(
      await readAs(c.admin, at.business, 'client_login.get', { clientId: at.clientId }),
    ).toMatchObject({ login: { state: 'active', personId: at.personId } });

    const login = await signedIn(invitationId, at.business);
    const subject = login.presented.subject;
    const answer = await reset?.fetch(
      new Request(`http://api.test${PASSWORD_SET_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: await mintFirstPassword(at.business, subject),
          password: PASSWORD,
        }),
      }),
    );
    expect({ status: answer?.status, body: await answer?.json() }).toStrictEqual({
      status: 200,
      body: { passwordSet: true },
    });
    expect(seen.map((one) => one.route)).toStrictEqual([`PUT /auth/v1/admin/users/${subject}`]);
    expect(JSON.parse(seen[0]?.body ?? '{}')).toStrictEqual({ password: PASSWORD });

    // No membership: no team role, so the team's reads and the login's own management are refused.
    expect(
      codeOf(await readAs(login, at.business, 'questionnaire.get', { clientId: at.clientId })),
    ).toBe('applied');
    for (const [read, body] of [
      ['questionnaire.get', { clientId: neighbour.clientId }],
      ['client_login.get', { clientId: at.clientId }],
      ['invitation.list', {}],
      ['record.get', { recordId: neighbour.clientId }],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- one read at a time
      const refused = await readAs(login, at.business, read, body);
      expect(codeOf(refused), read).not.toBe('applied');
      expect(JSON.stringify(refused)).not.toContain(neighbour.address);
    }
  });
});
