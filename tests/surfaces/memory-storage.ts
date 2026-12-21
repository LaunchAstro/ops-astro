// SPDX-License-Identifier: AGPL-3.0-only

import type { StorageLike } from '../../apps/web/src/session/token.ts';

export function memoryStorage(seed: Record<string, string>): StorageLike {
  const held = new Map(Object.entries(seed));
  return {
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: (key) => void held.delete(key),
  };
}
