// SPDX-License-Identifier: AGPL-3.0-only
//
// The endings worker's one key (#4075): what it seals, what it does not, and
// that a process holding the whole keyring cannot stand in for it unseen.

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { hostedAnswers } from '../../apps/endings/hosted-answers.ts';
import { createAuthAdminHandler } from '../../apps/auth-admin/handler.ts';
import { writeAuditEvent } from '../../packages/core-commands/src/commands/audit.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import {
  credentialKeyring,
  withCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';
import { ownerResetSubkey } from '../../packages/core-records/src/authority/credential-mac.ts';
import {
  isPlacedKey,
  OWNER_RESET_EVENT,
  ownerResetKey,
  ownerResetKeyFrom,
  type TenantQuery,
} from '../../packages/core-records/src/index.ts';

const main = randomBytes(32);
const ring = credentialKeyring('main/a', new Map([['main/a', main]]));
const key = ownerResetKey('main/a', ownerResetSubkey(main));
const businessId = randomUUID();
const actorId = randomUUID();
const body = payloadDigest({ reset: randomUUID() });
const event = { actorId, outcome: 'applied', payloadDigest: body } as const;

/** What was stored as the event's digest, with the whole keyring held by the process. */
async function stored(command: string, own?: typeof key): Promise<unknown> {
  let digest: unknown;
  const tx = {
    businessId,
    query: (_text: string, values: readonly unknown[]) => {
      digest = values[8];
      return Promise.resolve([{ id: '', seq: '1', hash: '' }]);
    },
  } as unknown as TenantQuery;
  await withCredentialKeys({ ok: true, keys: ring }, () =>
    writeAuditEvent(tx, {
      ...event,
      command,
      ...(own === undefined ? {} : { ownerResetKey: own }),
    }),
  );
  return digest;
}

it('the event needs its own key also where the keyring is held, and the key takes no other event', async () => {
  await expect(stored(OWNER_RESET_EVENT)).rejects.toThrow('that event needs it');
  await expect(stored('task.create', key)).rejects.toThrow('seals that one event');
  expect(await stored(OWNER_RESET_EVENT, key)).toBe(key.seal(businessId, actorId, body));
  expect(await stored('task.create')).toBe(ring.auditMac(businessId, actorId, 'task.create', body));
});

it('a holder of the keyring makes the same key; the shared audit digest and the mark are other bytes', () => {
  const sealed = key.seal(businessId, actorId, body);
  const again = ring.ownerResetKey('main/a');
  expect(again?.seal(businessId, actorId, body)).toBe(sealed);
  expect(again?.mark).toBe(key.mark);
  expect(ring.ownerResetKey('main/b')).toBeUndefined();
  expect(ring.auditMac(businessId, actorId, OWNER_RESET_EVENT, body)).not.toBe(sealed);
  expect(key.mark).not.toBe(sealed);
  // The narrow bytes, taken for a main key or used as they are, give nothing the keyring gives.
  const narrow = ownerResetSubkey(main);
  const posing = credentialKeyring('main/a', new Map([['main/a', narrow]]));
  const identity = { businessId, agentActorId: actorId, delegationId: randomUUID() };
  expect(posing.auditMac(businessId, actorId, 'task.create', body)).not.toBe(
    ring.auditMac(businessId, actorId, 'task.create', body),
  );
  expect(posing.derive('main/a', identity)).not.toBe(ring.derive('main/a', identity));
  expect(createHmac('sha256', narrow).update(body).digest('hex')).not.toBe(sealed);
});

it('only the key that was placed is taken', () => {
  const other = ownerResetKey('main/a', randomBytes(32));
  expect(isPlacedKey(key, 'main/a', key.mark)).toBe(true);
  expect(isPlacedKey(other, 'main/a', key.mark)).toBe(false);
  expect(isPlacedKey(key, 'main/b', key.mark)).toBe(false);
  expect(isPlacedKey(key, 'main/a', null)).toBe(false);
  expect(isPlacedKey(key, 'main/a', '')).toBe(false);
});

it('settings that are missing, half there, too short or not as written give no key', () => {
  const OWNER_RESET_AUDIT_KEY = randomBytes(32).toString('base64url');
  const OWNER_RESET_AUDIT_KEY_ID = 'main/a';
  const whole = { OWNER_RESET_AUDIT_KEY_ID, OWNER_RESET_AUDIT_KEY };
  expect(ownerResetKeyFrom(whole).ok).toBe(true);
  for (const [fault, settings] of [
    ['no-audit-key', {}],
    ['malformed-audit-key', { OWNER_RESET_AUDIT_KEY_ID }],
    ['malformed-audit-key', { OWNER_RESET_AUDIT_KEY }],
    ['malformed-audit-key', { ...whole, OWNER_RESET_AUDIT_KEY: `${OWNER_RESET_AUDIT_KEY}=` }],
    ['malformed-audit-key', { ...whole, OWNER_RESET_AUDIT_KEY: 'c2hvcnQ' }],
    ['malformed-audit-key', { ...whole, OWNER_RESET_AUDIT_KEY_ID: 'two words' }],
    ['keyring-present', { ...whole, DELEGATION_CREDENTIAL_KEYS: '' }],
  ] as const) {
    expect(ownerResetKeyFrom(settings), JSON.stringify(Object.keys(settings))).toEqual({
      ok: false,
      fault,
    });
  }
});

it('the hosted function is asked for nothing, and only its own refusal counts as an answer', async () => {
  const secret = randomBytes(32).toString('base64url');
  const ran: unknown[] = [];
  const handler = createAuthAdminHandler({
    secret,
    run: async (request) => {
      ran.push(request);
      return await Promise.resolve({ ok: true, value: 'done' });
    },
  });
  const issuer = 'https://project.example.test/auth/v1';
  const urls: string[] = [];
  const send: typeof fetch = async (input, init) => {
    urls.push(String(input));
    // `redirect: 'error'` belongs to the caller's side; a request made here takes the rest.
    const { redirect: _redirect, ...rest } = init ?? {};
    return await handler(new Request(String(input), rest));
  };
  expect(await hostedAnswers(issuer, secret, send)).toBe(true);
  expect(urls).toEqual(['https://project.example.test/functions/v1/auth-admin']);
  expect(ran).toEqual([]);
  expect(await hostedAnswers(issuer, randomBytes(32).toString('base64url'), send)).toBe(false);
  for (const answer of [
    async () => await Promise.resolve(new Response('not found', { status: 404 })),
    async () => await Promise.resolve(new Response('{}', { status: 400 })),
    async () => await Promise.resolve(Response.json({ ok: true, value: 'done' })),
    async () => await Promise.reject(new Error('unreachable')),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one answer after another
    expect(await hostedAnswers(issuer, secret, answer)).toBe(false);
  }
});
