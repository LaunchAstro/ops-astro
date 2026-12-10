// SPDX-License-Identifier: AGPL-3.0-only
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  DATABASE_STORAGE,
  type ObjectTransfers,
} from '../../../core-records/src/review/storage.ts';
import { commandMediaStore } from '../../../core-records/src/review/media-budget.ts';

export type MediaReadBack = ObjectTransfers['readBack'];
const observations = new AsyncLocalStorage<MediaReadBack | undefined>();
export function withMediaReadBack<T>(readBack: MediaReadBack | undefined, run: () => T): T {
  return observations.run(readBack, run);
}
export function deploymentMediaReadBack(): MediaReadBack | undefined {
  const readBack = observations.getStore();
  return readBack === undefined
    ? undefined
    : commandMediaStore({ ...DATABASE_STORAGE, readBack }).readBack;
}
