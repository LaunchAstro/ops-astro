// SPDX-License-Identifier: AGPL-3.0-only

import { createHmac, hkdfSync } from 'node:crypto';

/** Frozen domain for the sealed-body digest and its separate derived key. */
export const SECRET_DIGEST_DOMAIN = 'ops-astro/secret-payload-digest/v1';
const AUDIT_DIGEST_DOMAIN = 'ops-astro/audit-payload-digest/v1';
/** The one event `owner-reset-key.ts` seals, under a key of its own (#4075). */
export const OWNER_RESET_AUDIT_DOMAIN = 'ops-astro/owner-reset-audit/v1';

export const MINIMUM_KEY_BYTES = 32;
export const KEY_ID: RegExp = /^[A-Za-z0-9._@/-]{1,64}$/u;

/** One way: neither `key` nor any other of its subkeys can be had back from it. */
export const ownerResetSubkey = (key: Buffer): Buffer =>
  Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), OWNER_RESET_AUDIT_DOMAIN, 32));

export function valueKeyed(keyId: string, key: Buffer, encoded: readonly string[]): string {
  const subkey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), SECRET_DIGEST_DOMAIN, 32));
  const text = JSON.stringify([SECRET_DIGEST_DOMAIN, keyId, ...encoded]);
  return createHmac('sha256', subkey).update(text, 'utf8').digest('base64url');
}

/** Audit fingerprints cannot be used as sealed-value MACs or delegation credentials. */
export function auditKeyed(
  keyId: string,
  key: Buffer,
  businessId: string,
  actorId: string,
  command: string,
  digest: string,
): string {
  const subkey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), AUDIT_DIGEST_DOMAIN, 32));
  const text = JSON.stringify([
    AUDIT_DIGEST_DOMAIN,
    keyId,
    businessId.toLowerCase(),
    actorId.toLowerCase(),
    command,
    digest,
  ]);
  return createHmac('sha256', subkey).update(text, 'utf8').digest('hex');
}
