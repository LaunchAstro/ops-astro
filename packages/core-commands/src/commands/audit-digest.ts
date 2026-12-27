// SPDX-License-Identifier: AGPL-3.0-only

import { handedCredentialKeys } from '../../../core-records/src/authority/credential-keys.ts';
import {
  OWNER_RESET_EVENT,
  type OwnerResetKey,
} from '../../../core-records/src/authority/owner-reset-key.ts';

export type AuditOutcome = 'applied' | 'refused' | 'replayed' | 'failed';

interface AuditFingerprint {
  readonly actorId: string;
  readonly command: string;
  readonly payloadDigest: string;
  readonly outcome: AuditOutcome;
  readonly ownerResetKey?: OwnerResetKey;
}

/** Audit readers cannot test a guessed body against the operation register's fingerprint. */
export function auditPayloadDigest(businessId: string, event: AuditFingerprint): string {
  // The owner's reset has a key of its own, handed over with the event. It is asked for also where
  // the keyring is held, so a process without it cannot pass for one that has it.
  const own = event.ownerResetKey;
  if ((event.command === OWNER_RESET_EVENT) !== (own !== undefined)) {
    throw new Error('the owner reset key seals that one event, and that event needs it');
  }
  if (own !== undefined) return own.seal(businessId, event.actorId, event.payloadDigest);
  const keys = handedCredentialKeys();
  if (keys.ok) {
    return keys.keys.auditMac(businessId, event.actorId, event.command, event.payloadDigest);
  }
  // A missing-key refusal still leaves evidence, without a fingerprint of the private body.
  if (event.outcome === 'refused' || event.outcome === 'failed') return '0'.repeat(64);
  throw new Error('audit keyring unavailable');
}
