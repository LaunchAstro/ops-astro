// SPDX-License-Identifier: AGPL-3.0-only
import type { Server } from 'node:http';

/** Bind the runner, releasing its home on any bind failure before the caller retries. */
export async function listenLoopback(
  server: Server,
  port: number,
  releaseHome: () => void,
): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    releaseHome();
    throw error;
  }
}
