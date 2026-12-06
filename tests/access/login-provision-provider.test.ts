// SPDX-License-Identifier: AGPL-3.0-only
//
// #1734 against the real login provider: the pinned GoTrue the C40 proof
// starts (`tests/api/c40-password-set-provider-containers.mjs` sets
// C40_AUTH_URL and SOL_AUTH_KEYS; without them these skip). An invitation
// accepted in alpha is made at GoTrue under the accept's subject by the
// endings loop's pass, its address confirmed; a second pass asks nothing; a
// repeat of the call after a lost answer meets GoTrue's own `email_exists`
// and reads our id back as made; the same address accepted in bravo, under
// another subject, is held, and GoTrue still holds alpha's user alone.

import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';
import { retryOwedSteps } from '../../apps/endings/pass.ts';
import { acceptInvitation, type LoginProvider } from '../../packages/core-commands/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
// @ts-expect-error -- existing local JavaScript tool has no declarations
import { serviceToken } from '../../scripts/local/signing-key.mjs';
import {
  addressFor,
  as,
  c,
  linkIn,
  noDatabase,
  send,
  useInvitationWorld,
  w,
} from './c39-t-world.ts';
import { one } from './enrolment-accept-world.ts';

const issuer = process.env['C40_AUTH_URL'];
const keysPath = process.env['SOL_AUTH_KEYS'] ?? '';

useInvitationWorld();

let logins: LoginProvider;
let key: string;

beforeAll(async () => {
  if (issuer === undefined) return;
  key = await serviceToken(JSON.parse(readFileSync(keysPath, 'utf8')));
  logins = createGoTrueLogins({ baseUrl: issuer, adminKey: () => Promise.resolve(key) });
});

/** `address` invited into `business` and accepted there: the owed row and the login's subject. */
async function acceptedAs(address: string, business: BusinessId) {
  const who = business === w.alpha ? c.admin : c.bravoAdmin;
  const made = await as(who, 'invitation.create', {
    name: 'Jo Joiner',
    email: address,
    role: 'member',
  });
  const id = String((made as { recordId?: unknown }).recordId);
  expect(await send(id, business)).toMatchObject({ ok: true });
  const { token } = linkIn(w.provider.outbox.at(-1)?.body);
  expect(await acceptInvitation(w.db.app, token)).toStrictEqual({ ok: true });
  return await one<{ id: string; subject: string }>(
    `select p.id, l.subject from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
      where p.invitation_id = $1`,
    [id],
  );
}

/** GoTrue's own record of the user, read with the admin key. */
async function providerUser(subject: string): Promise<Record<string, unknown> | undefined> {
  const response = await fetch(`${String(issuer)}/admin/users/${subject}`, {
    headers: { authorization: `Bearer ${key}`, apikey: key },
  });
  return response.ok ? ((await response.json()) as Record<string, unknown>) : undefined;
}

const stateOf = async (id: string) =>
  await one<{ state: string; tries: number }>(
    'select state, tries from login_provisions where id = $1',
    [id],
  );

async function madeAtTheRealProvider(): Promise<void> {
  const address = addressFor('real-joiner');
  const alpha = await acceptedAs(address, w.alpha);
  await retryOwedSteps(w.db.admin, w.db.app, logins, 0);
  expect(await stateOf(alpha.id)).toEqual({ state: 'done', tries: 1 });
  const user = await providerUser(alpha.subject);
  expect(user).toMatchObject({ id: alpha.subject, email: address.toLowerCase() });
  expect(typeof user?.['email_confirmed_at']).toBe('string');
  // A second pass asks nothing.
  await retryOwedSteps(w.db.admin, w.db.app, logins, 0);
  expect(await stateOf(alpha.id)).toEqual({ state: 'done', tries: 1 });
  // The call again, as after a lost answer: GoTrue's email_exists, our id read back, made.
  expect(await logins.createUser?.(alpha.subject, address)).toEqual({ ok: true, value: 'made' });
  // The same address accepted in bravo, under bravo's own subject: held, nothing made for it.
  const bravo = await acceptedAs(address, w.bravo);
  expect(bravo.subject).not.toBe(alpha.subject);
  await retryOwedSteps(w.db.admin, w.db.app, logins, 0);
  expect(await stateOf(bravo.id)).toEqual({ state: 'held', tries: 1 });
  expect(await providerUser(bravo.subject)).toBeUndefined();
  expect(await providerUser(alpha.subject)).toMatchObject({ id: alpha.subject });
}

describe.skipIf(noDatabase || issuer === undefined)('#1734 at the real login provider', () => {
  it(
    "#1734 provider: the endings pass makes alpha's login under its subject, confirmed; bravo's same address is held",
    madeAtTheRealProvider,
  );
});
