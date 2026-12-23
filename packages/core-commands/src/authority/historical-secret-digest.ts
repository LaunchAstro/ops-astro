// SPDX-License-Identifier: AGPL-3.0-only
import { timingSafeEqual } from 'node:crypto';
import { payloadDigest } from '../../../core-digest/src/index.ts';
import type { DelegationCredentialKeys } from '../../../core-records/src/index.ts';

export const HISTORICAL_SECRET_PREFIX = 'secret-digest-v1:';
// No canonical JSON value begins with `o`. This input cannot collide with a secret value.
export const HISTORICAL_SECRET_DOMAIN = 'ops-astro/historical-secret-digest/v1:';
const HEX = /^[0-9a-f]{64}$/u;
const ZERO = '0'.repeat(64);

export interface HistoricalDigestOwner {
  readonly businessId: string;
  readonly actorId: string;
}

const taggedMac = (mac: string): string =>
  `${HISTORICAL_SECRET_PREFIX}${payloadDigest({ historicalSecretDigest: mac })}`;

export function isHistoricalSecretDigest(digest: string): boolean {
  return (
    digest.startsWith(HISTORICAL_SECRET_PREFIX) &&
    HEX.test(digest.slice(HISTORICAL_SECRET_PREFIX.length))
  );
}

/** Wrap an existing fingerprint; no request body or secret value is needed. */
export function wrapHistoricalSecretDigest(
  owner: HistoricalDigestOwner,
  digest: string,
  keys: DelegationCredentialKeys,
): string {
  if (!HEX.test(digest) || digest === ZERO) throw new Error('SECRET_DIGEST_NOT_WRAPPABLE');
  return taggedMac(
    keys.valueMac(owner.businessId, owner.actorId, `${HISTORICAL_SECRET_DOMAIN}${digest}`),
  );
}

/** A legacy candidate under each still-held wrapping key, compared in constant time. */
export function historicalSecretDigestMatches(
  owner: HistoricalDigestOwner,
  candidate: string,
  stored: string,
  keys: DelegationCredentialKeys,
): boolean {
  if (!isHistoricalSecretDigest(stored) || !HEX.test(candidate) || candidate === ZERO) return false;
  return keys.valueMacMatches(
    owner.businessId,
    owner.actorId,
    `${HISTORICAL_SECRET_DOMAIN}${candidate}`,
    (mac) => timingSafeEqual(Buffer.from(taggedMac(mac)), Buffer.from(stored)),
  );
}
