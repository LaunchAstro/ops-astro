// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice app copy's refused audit row keeps no attempted value, but its digest is still any
// plain body's: the register and the audit compare it as they always have, a body carrying a
// `value` field included, with a keyring or without one. Only the secret's body is sealed.
// Made-up ids and text only.

import { describe, expect, it } from 'vitest';
import {
  SEALED_BODIES,
  UNKEPT_ATTEMPTS,
  comparablePayload,
  requestDigest,
} from '../../packages/core-commands/src/commands/payload.ts';
import type { UncheckedRequest } from '../../packages/core-commands/src/commands/requests.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import { credentialKeyring } from '../../packages/core-records/src/authority/credential-keys.ts';

const owner = {
  businessId: '11111111-1111-4111-8111-111111111111',
  actorId: '22222222-2222-4222-8222-222222222222',
};
const ring = credentialKeyring('proof', new Map([['proof', Buffer.alloc(32, 1)]]));

const body = (extra: Readonly<Record<string, unknown>>): UncheckedRequest =>
  ({
    command: 'questionnaire.import',
    operationId: '33333333-3333-4333-8333-333333333333',
    clientId: '44444444-4444-4444-8444-444444444444',
    spaceCode: 'space-made-up',
    version: 'voice-2026-10-22-v5',
    answers: { q_9b3091711feb: { main: 'Made Up Pty Ltd', followup: '', note: '' } },
    submittedAt: null,
    referenceCount: 0,
    ...extra,
  }) as unknown as UncheckedRequest;

describe('a voice app copy and the digest', () => {
  it('keeps no attempted value, and only the secret is sealed', () => {
    expect(UNKEPT_ATTEMPTS.has('questionnaire.import')).toBe(true);
    expect(UNKEPT_ATTEMPTS.has('secret.set')).toBe(true);
    expect([...SEALED_BODIES]).toEqual(['secret.set']);
  });

  it.each([
    ['no value field', {}],
    ['a value field', { value: 'Made Up answer' }],
  ])('digests as a plain body with %s, keyed or not', (_case, extra) => {
    const request = body(extra);
    const plain = { digest: payloadDigest(comparablePayload(request)), unkeyed: false };
    expect(requestDigest(owner, request, { ok: true, keys: ring })).toEqual(plain);
    expect(requestDigest(owner, request, { ok: false } as never)).toEqual(plain);
  });
});
