// SPDX-License-Identifier: AGPL-3.0-only
//
// The tokens a renewable session keeps (`renewals.ts`), sealed under a key
// only the API process holds, `SESSION_RENEWAL_KEY`. A reader of the database,
// the application's own role included, finds ciphertext: the provider's
// refresh token and the cookie's access token open only in the API.
//
// AES-256-GCM with a fresh 12-byte nonce per value and the full tag. The
// additional data names the session and the field, so a value copied onto
// another session's row, or from one column to the other, does not open. A
// sealed value is `v1.` then base64url of nonce, ciphertext and tag; the
// table's checks refuse anything else.
//
// Unlike custody's sealing (`custody/sealing.ts`), the sealer here also opens:
// the renewal must present the refresh token to the provider itself.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Which kept token a value is: the provider's refresh token, or the cookie's access token. */
export type SealedField = 'refresh' | 'access';

export interface RenewalSealer {
  readonly seal: (value: string, sessionId: string, field: SealedField) => string;
  /** The value, or undefined when it does not open here (another key, session or field). */
  readonly open: (sealed: string, sessionId: string, field: SealedField) => string | undefined;
}

const VERSION = 'v1';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

const additionalData = (sessionId: string, field: SealedField): Buffer =>
  Buffer.from(`ops-astro session renewal ${VERSION}|${sessionId.toLowerCase()}|${field}`, 'utf8');

/**
 * The key from `SESSION_RENEWAL_KEY` (32 random bytes, base64 or base64url):
 * the key, undefined when unset (no session renews), or a problem naming the
 * setting and never its value.
 */
export function renewalKeyFrom(encoded?: string): Buffer | undefined | string {
  if (encoded === undefined || encoded === '') return;
  const key = Buffer.from(encoded.trim(), 'base64');
  return key.length === KEY_BYTES
    ? key
    : `SESSION_RENEWAL_KEY must be ${KEY_BYTES} random bytes, base64-encoded.`;
}

/** The sealer under `key` (`renewalKeyFrom`). */
export function createRenewalSealer(key: Buffer): RenewalSealer {
  if (key.length !== KEY_BYTES) throw new Error(`a renewal key is ${KEY_BYTES} bytes`);
  const secret = Buffer.from(key);
  return {
    seal: (value, sessionId, field) => {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', secret, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(additionalData(sessionId, field));
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return `${VERSION}.${Buffer.concat([nonce, body, cipher.getAuthTag()]).toString('base64url')}`;
    },
    open: (sealed, sessionId, field) => {
      const [version, encoded, ...rest] = sealed.split('.');
      if (version !== VERSION || encoded === undefined || rest.length > 0) return;
      const bytes = Buffer.from(encoded, 'base64url');
      if (bytes.length < NONCE_BYTES + TAG_BYTES) return;
      const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, NONCE_BYTES), {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(additionalData(sessionId, field));
      decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
      const body = decipher.update(bytes.subarray(NONCE_BYTES, bytes.length - TAG_BYTES));
      let opened: string | undefined;
      try {
        opened = Buffer.concat([body, decipher.final()]).toString('utf8');
      } catch {
        // The tag does not match: another key, session or column, or the value altered.
      }
      return opened;
    },
  };
}
