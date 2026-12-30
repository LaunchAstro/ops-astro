// SPDX-License-Identifier: AGPL-3.0-only
import type { ObjectTransfers } from './storage.ts';

export class MediaStoreExpired extends Error {
  constructor() {
    super('media store deadline expired');
  }
}

/** One lazy absolute deadline shared by every store leg of one command. */
export function commandMediaStore(store: ObjectTransfers, budgetMs = 30_000): ObjectTransfers {
  let deadlineAt: number | undefined;
  const call = async <T>(run: (deadline: number) => Promise<T>): Promise<T> => {
    const deadline = (deadlineAt ??= Date.now() + budgetMs);
    if (Date.now() >= deadline) throw new MediaStoreExpired();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        run(deadline),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new MediaStoreExpired()),
            Math.max(0, deadline + 1000 - Date.now()),
          );
        }),
      ]);
      if (Date.now() >= deadline) throw new MediaStoreExpired();
      return result;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    partBytes: store.partBytes,
    open: async (key) => await call((deadline) => store.open(key, deadline)),
    signPart: async (key, uploadId, partNumber, lifeSeconds) =>
      await call((deadline) => store.signPart(key, uploadId, partNumber, lifeSeconds, deadline)),
    listParts: async (key, uploadId) =>
      await call((deadline) => store.listParts(key, uploadId, deadline)),
    complete: async (key, uploadId, parts) =>
      await call((deadline) => store.complete(key, uploadId, parts, deadline)),
    abort: async (key, uploadId) => await call((deadline) => store.abort(key, uploadId, deadline)),
    remove: async (key) => await call((deadline) => store.remove(key, deadline)),
    head: async (key) => await call((deadline) => store.head(key, deadline)),
    signRead: async (key, lifeSeconds, _deadlineAt, disposition, expectedTag) =>
      await call((deadline) =>
        store.signRead(key, lifeSeconds, deadline, disposition, expectedTag),
      ),
    readRange: async (key, from, length) =>
      await call((deadline) => store.readRange(key, from, length, deadline)),
    readBack: async () => await call((deadline) => store.readBack(deadline)),
  };
}
