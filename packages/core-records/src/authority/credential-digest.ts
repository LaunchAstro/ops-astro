// SPDX-License-Identifier: AGPL-3.0-only
//
// The one digest a stored credential is kept as, for a delegation's and an
// agent credential's alike: SHA-256 of the secret, in hex. Its own module so
// that `delegations.ts` can ask `agentMayHold` (agent-credentials.ts) while
// agent-credentials.ts keeps this digest, with no import cycle (#2649).

import { createHash } from 'node:crypto';

export function digestOf(credential: string): string {
  return createHash('sha256').update(credential, 'utf8').digest('hex');
}
