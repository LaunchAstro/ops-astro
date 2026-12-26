// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What `work` settles with, or `slow` once `milliseconds` are up. The timer is
 * cleared when either is known, so none is left to hold a process open. It is
 * never asked to let go of one itself: Supabase's runtime gives a number for a
 * timer, with no `unref` (#4014).
 */
export async function orSlow<T>(work: Promise<T>, milliseconds: number): Promise<T | 'slow'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<'slow'>((resolve) => {
    timer = setTimeout(() => resolve('slow'), milliseconds);
  });
  try {
    return await Promise.race([work, slow]);
  } finally {
    clearTimeout(timer);
  }
}
