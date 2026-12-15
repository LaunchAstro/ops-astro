// SPDX-License-Identifier: AGPL-3.0-only

import type { SSEStreamingApi } from 'hono/streaming';

export const noop = (): void => {};

/** A stream that records nothing and can be aborted, as the tab leaving does. */
export function abortable(): SSEStreamingApi {
  let aborted = false;
  const onAbort: (() => void)[] = [];
  return {
    get aborted() {
      return aborted;
    },
    onAbort(callback: () => void) {
      onAbort.push(callback);
    },
    writeSSE: () => Promise.resolve(),
    abort() {
      aborted = true;
      for (const callback of onAbort) callback();
    },
  } as unknown as SSEStreamingApi;
}

export const business = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const person = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const task = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const other = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

export const reach = (): Promise<string> => Promise.resolve('tasks');
export const shown = (): Promise<string> => Promise.resolve('inbox');
