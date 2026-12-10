// SPDX-License-Identifier: AGPL-3.0-only
import type { StoredCredential } from './credentials.ts';
import { withholds } from './redaction.ts';

export function researchEcho(values: readonly string[], credential: StoredCredential): boolean {
  return withholds(values, credential);
}
