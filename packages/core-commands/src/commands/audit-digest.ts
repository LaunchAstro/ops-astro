// SPDX-License-Identifier: AGPL-3.0-only

import { handedCredentialKeys } from '../../../core-records/src/authority/credential-keys.ts';

export type AuditOutcome = 'applied' | 'refused' | 'replayed' | 'failed';

interface AuditFingerprint {
  readonly actorId: string;
  readonly command: string;
  readonly payloadDigest: string;
  readonly outcome: AuditOutcome;
}

/** Audit readers cannot test a guessed body against the operation register's fingerprint. */
export function auditPayloadDigest(businessId: string, event: AuditFingerprint): string {
  const keys = handedCredentialKeys();
  if (keys.ok) {
    return keys.keys.auditMac(businessId, event.actorId, event.command, event.payloadDigest);
  }
  // A missing-key refusal still leaves evidence, without a fingerprint of the private body.
  if (event.outcome === 'refused' || event.outcome === 'failed') return '0'.repeat(64);
  throw new Error('audit keyring unavailable');
}
