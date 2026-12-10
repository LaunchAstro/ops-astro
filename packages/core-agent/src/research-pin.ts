// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

export interface ResearchParts {
  readonly upstream: Uint8Array;
  readonly prompt: Uint8Array;
  readonly tools: Uint8Array;
}

/** Names, lengths and raw bytes prevent a boundary or encoding change hiding in the pin. */
export function researchDigest(parts: ResearchParts): string {
  const hash = createHash('sha256').update('ops-astro/research-instructions/v1\0');
  for (const name of ['upstream', 'prompt', 'tools'] as const) {
    const bytes = parts[name];
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(bytes.byteLength));
    hash.update(name).update('\0').update(length).update(bytes);
  }
  return `sha256:${hash.digest('hex')}`;
}
