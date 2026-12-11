// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { mailCipher } from '../../packages/core-custody/src/mail-payload.ts';
import { decideMailRetry, MAIL_UNCERTAIN_MS } from '../../packages/core-custody/src/mail-retry.ts';

it('retains identical bytes but refuses ciphertext moved between jobs, businesses or keys', () => {
  const key = randomBytes(32).toString('base64url');
  const cipher = mailCipher(key);
  const scope = { businessId: 'one', jobId: 'job-one' };
  const payload = JSON.stringify({ token: randomBytes(32).toString('base64url') });
  const sealed = cipher.seal(scope, payload);
  expect(JSON.stringify(sealed)).not.toContain(payload);
  expect(cipher.open(scope, sealed)).toBe(payload);
  expect(cipher.seal(scope, payload).ciphertext).not.toBe(sealed.ciphertext);
  for (const wrong of [
    { ...scope, businessId: 'two' },
    { ...scope, jobId: 'job-two' },
  ]) {
    expect(() => cipher.open(wrong, sealed)).toThrow('could not be authenticated');
  }
  expect(() => mailCipher(randomBytes(32).toString('base64url')).open(scope, sealed)).toThrow(
    'could not be authenticated',
  );
  expect(() => cipher.open(scope, { ...sealed, digest: '0'.repeat(64) })).toThrow(
    'could not be authenticated',
  );
  expect(() => cipher.open(scope, { ...sealed, ciphertext: sealed.ciphertext.slice(1) })).toThrow(
    'could not be authenticated',
  );
});

const input = {
  now: 1_000_000,
  firstPossibleAt: 1_000_000,
  expiresAt: 1_000_000 + 7 * 86_400_000,
  attempt: 1,
  uncertainSince: null,
};

it('schedules the daily tail only for messages known never to have sent', () => {
  const delays = [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000, 86_400_000];
  delays.forEach((delay, index) => {
    expect(decideMailRetry({ ...input, attempt: index + 1, outcome: { kind: 'unsent' } })).toEqual({
      state: 'pending',
      nextAt: input.now + delay,
      uncertainSince: null,
    });
  });
});

it('a later refusal cannot erase an earlier unknown send or restart the duplicate window', () => {
  expect(
    decideMailRetry({
      ...input,
      now: input.now + MAIL_UNCERTAIN_MS - 60_000,
      uncertainSince: input.firstPossibleAt,
      outcome: { kind: 'unsent' },
    }),
  ).toEqual({ state: 'held' });
  expect(decideMailRetry({ ...input, attempt: 6, outcome: { kind: 'uncertain' } })).toEqual({
    state: 'held',
  });
  expect(
    decideMailRetry({ ...input, uncertainSince: input.now, outcome: { kind: 'permanent' } }),
  ).toEqual({ state: 'held' });
});

it('acceptance is terminal even after expiry; expiry and permanent refusals never schedule fresh mail', () => {
  expect(
    decideMailRetry({ ...input, expiresAt: 0, outcome: { kind: 'accepted', messageId: 'one' } }),
  ).toEqual({ state: 'accepted', messageId: 'one' });
  expect(
    decideMailRetry({ ...input, expiresAt: input.now + 30_000, outcome: { kind: 'unsent' } }),
  ).toEqual({ state: 'cancelled' });
  expect(decideMailRetry({ ...input, outcome: { kind: 'permanent' } })).toEqual({
    state: 'cancelled',
  });
});
