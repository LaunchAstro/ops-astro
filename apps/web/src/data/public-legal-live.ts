// SPDX-License-Identifier: AGPL-3.0-only
import type { LiveClient } from './live.ts';

/** The existing Realtime transport, admitted only by the unsigned public document route. */
export function publicLegalLive(
  address: string,
  read: (address: string, init?: RequestInit) => Promise<Response>,
): LiveClient {
  return {
    openLive: () => Promise.resolve('no-channel'),
    live: async (_path, init) => {
      const response = await read(`${address}/live/realtime`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'omit',
        body: init.body ?? null,
        signal: init.signal ?? null,
      });
      if (response.status === 404) return 'no-channel';
      return response.ok ? await response.json() : null;
    },
  };
}
