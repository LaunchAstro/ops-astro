// SPDX-License-Identifier: AGPL-3.0-only
import { AsyncLocalStorage } from 'node:async_hooks';

const providers = new AsyncLocalStorage<string | undefined>();

/** Trusted server binding only. A request operand cannot choose an agent's provider. */
export function withReferenceAgentProvider<T>(provider: string | undefined, run: () => T): T {
  return providers.run(provider, run);
}

export const referenceAgentProvider = (): string | undefined => providers.getStore();
