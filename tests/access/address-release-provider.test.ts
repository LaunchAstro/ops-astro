// SPDX-License-Identifier: AGPL-3.0-only
//
// An ended login's address given up at the real login provider: the pinned
// GoTrue the C40 proof starts (`tests/api/c40-password-set-provider-containers.mjs`
// sets C40_AUTH_URL and SOL_AUTH_KEYS; without them these skip), through the
// real adapter. A user made and banned is moved to its reserved address and
// stays banned, and a new user can then be made at the old address. A user
// GoTrue never made is made there, banned; asked again it is read back; and a
// make of that id at the old address, as a late provisioning make would send
// it, is refused by GoTrue's one user per id, so the address stays free.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';
import type { LoginProvider } from '../../packages/core-commands/src/index.ts';
// @ts-expect-error -- existing local JavaScript tool has no declarations
import { serviceToken } from '../../scripts/local/signing-key.mjs';
import { addressFor } from './c39-t-world.ts';

const issuer = process.env['C40_AUTH_URL'];
const keysPath = process.env['SOL_AUTH_KEYS'] ?? '';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

let logins: LoginProvider;
let key: string;

beforeAll(async () => {
  if (issuer === undefined) return;
  key = await serviceToken(JSON.parse(readFileSync(keysPath, 'utf8')));
  logins = createGoTrueLogins({ baseUrl: issuer, adminKey: () => Promise.resolve(key) });
});

/** GoTrue's own record of the user, read with the admin key: its address and whether banned. */
async function providerUser(
  subject: string,
): Promise<{ readonly email: unknown; readonly banned: boolean } | undefined> {
  const response = await fetch(`${String(issuer)}/admin/users/${subject}`, {
    headers: { authorization: `Bearer ${key}`, apikey: key },
  });
  if (!response.ok) return undefined;
  const user = (await response.json()) as Record<string, unknown>;
  const until = typeof user['banned_until'] === 'string' ? Date.parse(user['banned_until']) : 0;
  return { email: user['email'], banned: until > Date.now() + YEAR_MS };
}

async function movedAndStillBanned(): Promise<void> {
  const address = addressFor('real-released').toLowerCase();
  const old = randomUUID();
  expect(await logins.createUser?.(old, address)).toEqual({ ok: true, value: 'made' });
  expect(await logins.deactivate(old)).toEqual({ ok: true, value: undefined });
  expect(await logins.releaseAddress?.(old)).toEqual({ ok: true, value: undefined });
  expect(await providerUser(old)).toEqual({ email: `${old}@released.invalid`, banned: true });
  // Asked again, still done.
  expect(await logins.releaseAddress?.(old)).toEqual({ ok: true, value: undefined });
  const next = randomUUID();
  expect(await logins.createUser?.(next, address)).toEqual({ ok: true, value: 'made' });
  expect(await providerUser(next)).toEqual({ email: address, banned: false });
  expect(await providerUser(old)).toEqual({ email: `${old}@released.invalid`, banned: true });
}

async function neverMadeIsMadeBanned(): Promise<void> {
  const address = addressFor('real-never-made').toLowerCase();
  const old = randomUUID();
  expect(await logins.releaseAddress?.(old)).toEqual({ ok: true, value: undefined });
  expect(await providerUser(old)).toEqual({ email: `${old}@released.invalid`, banned: true });
  expect(await logins.releaseAddress?.(old)).toEqual({ ok: true, value: undefined });
  // A late make of the old id at the old address: GoTrue holds one user per id.
  const late = await logins.createUser?.(old, address);
  expect(late?.ok).toBe(false);
  expect(await providerUser(old)).toEqual({ email: `${old}@released.invalid`, banned: true });
  const next = randomUUID();
  expect(await logins.createUser?.(next, address)).toEqual({ ok: true, value: 'made' });
}

describe.skipIf(issuer === undefined)("an ended login's address at the real login provider", () => {
  it(
    'release: a made, banned user moves to its reserved address, still banned, and frees its own',
    movedAndStillBanned,
  );
  it(
    'release: a user never made is made banned there, and a late make of its id cannot take the address',
    neverMadeIsMadeBanned,
  );
});
