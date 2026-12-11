// SPDX-License-Identifier: AGPL-3.0-only
import { AsyncLocalStorage } from 'node:async_hooks';
import type { MediaScanner } from '../../../core-records/src/index.ts';

const scanners = new AsyncLocalStorage<MediaScanner | undefined>();

/** Deployment-only scanner injection. No request can enable scanning or supply a verdict. */
export function withReferenceScanner<T>(scanner: MediaScanner | undefined, run: () => T): T {
  return scanners.run(scanner, run);
}

export const referenceScanner = (): MediaScanner | undefined => scanners.getStore();
