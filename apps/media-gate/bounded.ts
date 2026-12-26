// SPDX-License-Identifier: AGPL-3.0-only
//
// Reading what another machine sends, within a size and a time (#4003). A
// length it declares is its own claim, so the bytes are counted as they come,
// and a transport that ignores its signal is not waited for.

/** The work, or a rejection once the signal fires, whatever the work does then. */
export async function raced<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // Work given up here may still fail later; nobody waits for it, so it must not end the process.
  work.catch(() => {});
  signal.throwIfAborted();
  const done = new AbortController();
  const fired = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('out of time')), {
      once: true,
      signal: done.signal,
    });
  });
  try {
    return await Promise.race([work, fired]);
  } finally {
    done.abort();
  }
}

/**
 * A body's bytes, whole: `too_large` past `most`, the rest unread. Rejects when the body breaks
 * off or the signal fires first.
 */
export async function bytesOf(
  body: ReadableStream<Uint8Array> | null,
  most: number,
  signal: AbortSignal,
): Promise<Uint8Array | 'too_large'> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
      const next = await raced(reader.read(), signal);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > most) return 'too_large';
      chunks.push(next.value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return whole;
}
