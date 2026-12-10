// SPDX-License-Identifier: AGPL-3.0-only
export interface ResearchParts {
  readonly upstream: Uint8Array;
  readonly prompt: Uint8Array;
  readonly tools: Uint8Array;
}

export function researchDigest(_parts: ResearchParts): string {
  return 'unimplemented';
}
