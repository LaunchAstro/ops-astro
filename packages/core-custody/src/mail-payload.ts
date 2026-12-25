// SPDX-License-Identifier: AGPL-3.0-only
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** Ciphertext belongs to exactly one business, job and format version. */
export interface MailPayloadScope {
  readonly businessId: string;
  readonly jobId: string;
}

export interface SealedMail {
  readonly ciphertext: string;
  readonly digest: string;
}

export interface MailCipher {
  seal(scope: MailPayloadScope, payload: string): SealedMail;
  open(scope: MailPayloadScope, sealed: SealedMail): string;
}

const MAX_BYTES = 16 * 1024;
const aad = ({ businessId, jobId }: MailPayloadScope): Buffer =>
  Buffer.from(JSON.stringify(['ops-mail', 1, businessId, jobId]));
const digestOf = (payload: string): string => createHash('sha256').update(payload).digest('hex');

/** One deployment key; rotate only after draining or reconciling its retained jobs. */
export function mailCipher(encodedKey: string): MailCipher {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(encodedKey)) throw new Error('MAIL_PAYLOAD_KEY is invalid.');
  const key = Buffer.from(encodedKey, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== encodedKey) {
    throw new Error('MAIL_PAYLOAD_KEY is invalid.');
  }
  return {
    seal(scope, payload) {
      if (Buffer.byteLength(payload) > MAX_BYTES) throw new Error('Mail payload is too large.');
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
      cipher.setAAD(aad(scope));
      const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
      return {
        ciphertext: Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url'),
        digest: digestOf(payload),
      };
    },
    open(scope, sealed) {
      try {
        if (sealed.ciphertext.length > 22_000) throw new Error();
        const bytes = Buffer.from(sealed.ciphertext, 'base64url');
        if (bytes.length < 28 || bytes.toString('base64url') !== sealed.ciphertext)
          throw new Error();
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), {
          authTagLength: 16,
        });
        decipher.setAAD(aad(scope));
        decipher.setAuthTag(bytes.subarray(12, 28));
        const payload = Buffer.concat([
          decipher.update(bytes.subarray(28)),
          decipher.final(),
        ]).toString('utf8');
        if (digestOf(payload) !== sealed.digest || Buffer.byteLength(payload) > MAX_BYTES) {
          throw new Error();
        }
        return payload;
      } catch {
        // Never attach a cause: database and provider errors can contain credentials or tokens.
        throw new Error('Mail payload could not be authenticated.');
      }
    },
  };
}
