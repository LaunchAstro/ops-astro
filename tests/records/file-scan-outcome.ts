// SPDX-License-Identifier: AGPL-3.0-only

/** Thrown by a case to end its transaction once its statement was taken. */
export class RolledBack extends Error {}

/** `taken`, or how it was refused: by the guard, or because the role holds no such right. */
export async function outcomeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof RolledBack) return 'taken';
    const { code } = error as { code?: string };
    const message = error instanceof Error ? error.message : String(error);
    if (code === '23514' && message.includes('this step is not open')) return 'guard';
    if (code === '42501' && message.includes('permission denied')) return 'no right';
    return `${String(code)} ${message}`;
  }
  return 'committed';
}
