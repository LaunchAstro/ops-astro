// SPDX-License-Identifier: AGPL-3.0-only
//
// Two uses of the credential keyring that other packages need, offered without the keyring
// (`credential-keys.ts`): a caller gets the fingerprint, or its work run, and never the keys.

import {
  handedCredentialKeys,
  parseCredentialKeys,
  withCredentialKeys,
} from './credential-keys.ts';

/** An audit fingerprint under the handed keyring; nothing when this process was handed none. */
export function handedAuditMac(
  businessId: string,
  actorId: string,
  command: string,
  digest: string,
): string | undefined {
  const held = handedCredentialKeys();
  return held.ok ? held.keys.auditMac(businessId, actorId, command, digest) : undefined;
}

/**
 * Runs work under the keyring these two settings name, never the local key file; nothing when
 * they name none that may be used, so a caller can refuse before it opens anything.
 */
export function runnerUnderKeys(
  activeKeyId: string | undefined,
  keyring: string | undefined,
): (<T>(run: () => T) => T) | undefined {
  const keys = parseCredentialKeys(activeKeyId, keyring);
  return keys.ok ? (run) => withCredentialKeys(keys, run) : undefined;
}
