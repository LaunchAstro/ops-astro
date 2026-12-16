// SPDX-License-Identifier: AGPL-3.0-only

import { act } from 'react';

/** One macrotask, so a read is a round trip rather than an immediate answer. */
export const pause = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/** Let the deferred reads land, React included. */
export const tick = async (): Promise<void> => {
  await act(async () => {
    await pause();
    await pause();
    await pause();
  });
};
