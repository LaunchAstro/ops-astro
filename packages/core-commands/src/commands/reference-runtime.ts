// SPDX-License-Identifier: AGPL-3.0-only
import { AsyncLocalStorage } from 'node:async_hooks';
import type { MediaScanner } from '../../../core-records/src/index.ts';

const scanners = new AsyncLocalStorage<MediaScanner | undefined>();
const providers = new AsyncLocalStorage<string | undefined>();

/** Deployment-only scanner injection. No request can enable scanning or supply a verdict. */
export function withReferenceScanner<T>(scanner: MediaScanner | undefined, run: () => T): T {
  return scanners.run(scanner, run);
}

export const referenceScanner = (): MediaScanner | undefined => scanners.getStore();

/** Trusted server binding only. A request operand cannot choose an agent's provider. */
export function withReferenceAgentProvider<T>(provider: string | undefined, run: () => T): T {
  return providers.run(provider, run);
}

export const referenceAgentProvider = (): string | undefined => providers.getStore();
