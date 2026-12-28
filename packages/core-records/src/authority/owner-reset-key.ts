// SPDX-License-Identifier: AGPL-3.0-only
//
// The key that seals ONE audit event, the reset of the named owner's second
// step (#4075), and no other. The endings worker writes that event and no other
// applied one, so it is given this key and neither the keyring nor the subkey
// the other audit events share. It is made one way from the keyring's active
// key under a domain of its own, or drawn for this alone.
//
// The event's name is part of what is sealed and is fixed here, so no caller
// can have another event sealed. The mark is a second text under the same key,
// kept in the database when the key is placed: a key that does not give it is
// not the one that was placed. A mark is never an event's digest, as each
// text begins with a word of its own.

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  KEY_ID,
  MINIMUM_KEY_BYTES,
  OWNER_RESET_AUDIT_DOMAIN,
  ownerResetSubkey,
} from './credential-mac.ts';

export const OWNER_RESET_EVENT = 'owner.reset_by_recovery_login';

/** The endings worker's two settings, and no other process's. */
export const OWNER_RESET_KEY_ID_VARIABLE = 'OWNER_RESET_AUDIT_KEY_ID';
export const OWNER_RESET_KEY_VARIABLE = 'OWNER_RESET_AUDIT_KEY';

export interface OwnerResetKey {
  readonly keyId: string;
  /** The digest stored in the event, over its body's own digest. */
  seal(businessId: string, actorId: string, bodyDigest: string): string;
  /** Kept beside the key's id in the database; compared before every use. */
  readonly mark: string;
}

/** Why there is no key to use. A word for a fixed line, never a value. */
export type OwnerResetKeyFault = 'no-audit-key' | 'malformed-audit-key' | 'keyring-present';
export type OwnerResetKeyDecision =
  | { readonly ok: true; readonly key: OwnerResetKey }
  | { readonly ok: false; readonly fault: OwnerResetKeyFault };

/** The key over bytes already checked; they are copied and never handed out. */
export function ownerResetKey(keyId: string, bytes: Buffer): OwnerResetKey {
  const held = Buffer.from(bytes);
  const under = (parts: readonly string[]): string =>
    createHmac('sha256', held)
      .update(JSON.stringify([OWNER_RESET_AUDIT_DOMAIN, ...parts]), 'utf8')
      .digest('hex');
  return {
    keyId,
    mark: under(['mark', keyId]),
    seal: (businessId, actorId, bodyDigest) =>
      under([
        'event',
        keyId,
        businessId.toLowerCase(),
        actorId.toLowerCase(),
        OWNER_RESET_EVENT,
        bodyDigest,
      ]),
  };
}

/** The one made from the main key `main`, whose id it keeps. */
export const ownerResetKeyUnder = (keyId: string, main: Buffer): OwnerResetKey =>
  ownerResetKey(keyId, ownerResetSubkey(main));

/** Whether `key` is the one that was placed: its id, and its mark in constant time. */
export function isPlacedKey(
  key: OwnerResetKey,
  keyId: string | null,
  mark: string | null,
): boolean {
  if (keyId !== key.keyId || mark === null || mark.length !== key.mark.length) return false;
  return timingSafeEqual(Buffer.from(mark, 'utf8'), Buffer.from(key.mark, 'utf8'));
}

/**
 * The key from the worker's settings. Malformed is refused, never repaired;
 * and any setting of the whole keyring beside it is refused too, so that
 * nobody helps by placing that one here.
 */
export function ownerResetKeyFrom(
  environment: Readonly<Record<string, string | undefined>>,
): OwnerResetKeyDecision {
  if (Object.keys(environment).some((name) => name.startsWith('DELEGATION_CREDENTIAL_')))
    return { ok: false, fault: 'keyring-present' };
  const keyId = environment[OWNER_RESET_KEY_ID_VARIABLE] ?? '';
  const encoded = environment[OWNER_RESET_KEY_VARIABLE] ?? '';
  if (keyId === '' && encoded === '') return { ok: false, fault: 'no-audit-key' };
  const bytes = Buffer.from(encoded, 'base64url');
  return KEY_ID.test(keyId) &&
    bytes.length >= MINIMUM_KEY_BYTES &&
    bytes.toString('base64url') === encoded
    ? { ok: true, key: ownerResetKey(keyId, bytes) }
    : { ok: false, fault: 'malformed-audit-key' };
}
