// SPDX-License-Identifier: AGPL-3.0-only

import type { CliAnswer } from './client.ts';

export type Run = (verb: string, payload: Readonly<Record<string, unknown>>) => Promise<CliAnswer>;

export interface SkippedSpace {
  /** The space's client id and code as the file gives them, when they have their shape. */
  readonly clientId: string | null;
  readonly spaceCode: string | null;
  readonly code: string;
  readonly why: readonly string[];
}
