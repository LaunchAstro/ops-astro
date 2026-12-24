// SPDX-License-Identifier: AGPL-3.0-only
// Mail retained before the cipher named its tag length must still open: a refused
// decrypt there loses the job's mail. The vector was sealed by mail-payload.ts at
// 5fa61eca (no authTagLength option) under a made-up key and made-up ids.
import { expect, it } from 'vitest';
import { mailCipher } from '../../packages/core-custody/src/mail-payload.ts';

const key = Buffer.alloc(32, 7).toString('base64url');
const scope = {
  businessId: '00000000-0000-4000-8000-000000000001',
  jobId: '00000000-0000-4000-8000-000000000002',
};
const sealedAt5fa61eca = {
  ciphertext:
    'mRACmsI3Kb_yfDcnCuA-F26wpEjNt5KuNzYS9fbfgLiuwW9Cvj2K1zyM5hjdpOwrsdi5dV5wPLczocKMlSV15y4UyjFz-ag',
  digest: '81ccbe49a8d335cec9fcdbca339b6a9991d838c4abdb3918f2638dab7d44869b',
};

it('opens mail sealed before the tag length was set, and still refuses it moved or altered', () => {
  const cipher = mailCipher(key);
  expect(cipher.open(scope, sealedAt5fa61eca)).toBe('Made-up mail sealed by the 5fa61eca cipher.');
  expect(() => cipher.open({ ...scope, jobId: scope.businessId }, sealedAt5fa61eca)).toThrow(
    'could not be authenticated',
  );
  // Characters 16 onward encode byte 12 onward: the first tag byte changes.
  const { ciphertext } = sealedAt5fa61eca;
  const altered = `${ciphertext.slice(0, 16)}${ciphertext[16] === 'A' ? 'B' : 'A'}${ciphertext.slice(17)}`;
  expect(() => cipher.open(scope, { ...sealedAt5fa61eca, ciphertext: altered })).toThrow(
    'could not be authenticated',
  );
});

it('seals in the same layout as before: 12-byte nonce, 16-byte tag, then the text', () => {
  const payload = 'Made-up mail sealed after the tag length was set.';
  const sealed = mailCipher(key).seal(scope, payload);
  const bytes = Buffer.from(sealed.ciphertext, 'base64url');
  expect(bytes.length).toBe(12 + 16 + Buffer.byteLength(payload));
});
