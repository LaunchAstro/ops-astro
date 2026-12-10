// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  comparablePayload,
  requestDigest,
  storedDigestMatches,
} from '../../packages/core-commands/src/commands/payload.ts';
import type { UncheckedRequest } from '../../packages/core-commands/src/commands/requests.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import {
  credentialKeyring,
  type DelegationCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';

const owner = {
  businessId: '11111111-1111-4111-8111-111111111111',
  actorId: '22222222-2222-4222-8222-222222222222',
};
const old = credentialKeyring('old', new Map([['old', Buffer.alloc(32, 1)]]));
const rotated = credentialKeyring(
  'new',
  new Map([
    ['old', Buffer.alloc(32, 1)],
    ['new', Buffer.alloc(32, 2)],
  ]),
);
const request: UncheckedRequest = {
  command: 'secret.set',
  operationId: 'historical-secret-retry',
  name: 'proof.key',
  value: '4821',
};
const decision = (keys: DelegationCredentialKeys) => ({ ok: true, keys }) as const;
const plain = payloadDigest(comparablePayload(request));
const keyed = requestDigest(owner, request, decision(old)).digest;
// The migration must consume only this already-stored fingerprint, never the request.
const wrap = (digest: string, keys = old) =>
  `secret-digest-v1:${payloadDigest({
    historicalSecretDigest: keys.valueMac(
      owner.businessId,
      owner.actorId,
      `ops-astro/historical-secret-digest/v1:${digest}`,
    ),
  })}`;

describe('replaying a historical secret digest after its offline migration', () => {
  it.each([
    ['plain', plain],
    ['already keyed', keyed],
  ])('recognises the same request after wrapping a %s fingerprint', (_kind, digest) => {
    expect(storedDigestMatches(owner, request, decision(old), wrap(digest))).toBe(true);
  });

  it.each([
    ['plain', plain],
    ['already keyed', keyed],
  ])('recognises a %s fingerprint after rotating both its keys', (_kind, digest) => {
    expect(storedDigestMatches(owner, request, decision(rotated), wrap(digest))).toBe(true);
    expect(storedDigestMatches(owner, request, decision(rotated), wrap(digest, rotated))).toBe(
      true,
    );
  });

  it('does not match a changed value, missing value or caller-supplied wrapper', () => {
    for (const value of ['4822', { historicalSecretDigest: wrap(plain) }, undefined]) {
      expect(storedDigestMatches(owner, { ...request, value }, decision(old), wrap(plain))).toBe(
        false,
      );
    }
  });

  it('does not match another business or person', () => {
    for (const changed of [
      { ...owner, businessId: owner.actorId },
      { ...owner, actorId: owner.businessId },
    ]) {
      expect(storedDigestMatches(changed, request, decision(old), wrap(plain))).toBe(false);
    }
  });

  it('refuses a missing or removed migration key', () => {
    expect(storedDigestMatches(owner, request, { ok: false, problem: 'absent' }, wrap(plain))).toBe(
      false,
    );
    const removed = credentialKeyring('new', new Map([['new', Buffer.alloc(32, 2)]]));
    expect(storedDigestMatches(owner, request, decision(removed), wrap(plain))).toBe(false);
  });

  it('recognises a refused request that had no value, without equating absence and null', () => {
    const { value: _value, ...missing } = request;
    const digest = wrap(payloadDigest(comparablePayload(missing)));
    expect(storedDigestMatches(owner, missing, decision(old), digest)).toBe(true);
    expect(storedDigestMatches(owner, { ...missing, value: null }, decision(old), digest)).toBe(
      false,
    );
  });

  it('never recognises the value-free missing-key mark as an old request', () => {
    const digest = requestDigest(owner, request, { ok: false, problem: 'absent' }).digest;
    expect(storedDigestMatches(owner, request, decision(old), wrap(digest))).toBe(false);
  });

  it('keeps unwrapped legacy and keyed retries working', () => {
    expect(storedDigestMatches(owner, request, decision(rotated), plain)).toBe(true);
    expect(storedDigestMatches(owner, request, decision(rotated), keyed)).toBe(true);
  });

  it('does not match a tagged fingerprint for another command or malformed tag', () => {
    expect(
      storedDigestMatches(
        owner,
        { ...request, command: 'task.create' },
        decision(old),
        wrap(plain),
      ),
    ).toBe(false);
    expect(storedDigestMatches(owner, request, decision(old), `secret-digest-v2:${plain}`)).toBe(
      false,
    );
  });
});
