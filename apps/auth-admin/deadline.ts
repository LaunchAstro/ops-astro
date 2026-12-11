// SPDX-License-Identifier: AGPL-3.0-only
/** One deadline covers connecting, headers and body, including a transport ignoring abort. */
export async function withinDeadline<T>(
  milliseconds: number,
  fallback: T,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(fallback);
        }, milliseconds);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
