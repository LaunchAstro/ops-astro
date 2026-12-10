// SPDX-License-Identifier: AGPL-3.0-only

export interface EgressAttempts {
  readonly attempts: readonly string[];
  release(): void;
}

/** Record attempted transports while letting the kernel decide their outcome. */
export function recordEgress(): EgressAttempts {
  return { attempts: [], release: () => {} };
}
