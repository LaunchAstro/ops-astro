// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277: the two pieces of the hosted transport (`live-realtime.ts`) that
// hold no connection: reading the mint's answer, and pacing what a page is
// told. A page topic is told at once on its first signal; a signal within 3
// seconds of the last telling is told when those 3 seconds end, with every
// kind that waited (LB-D10, D32, D33).

export const PACE_MS = 3_000;

/** The mint's answer: the JSON of a 2xx, null when refused or unreachable, or `no-channel` for a bare 404. */
export type Mint = (topics: readonly string[], signal: AbortSignal) => Promise<unknown>;

export type Kind = 'changed' | 'inbox';

export interface Minted {
  readonly token: string;
  readonly exp: number;
  readonly url: string;
  readonly apiKey: string;
  /** Each channel topic and the page topics it serves. */
  readonly serves: ReadonlyMap<string, readonly string[]>;
  readonly refused: readonly string[];
}

const strings = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** The mint's answer read as PR 2's route writes it, or undefined. */
export function mintedOf(answer: unknown): Minted | undefined {
  if (typeof answer !== 'object' || answer === null) return;
  const { token, exp, url, apiKey, topics, refused } = answer as Record<string, unknown>;
  if (typeof token !== 'string' || typeof exp !== 'number' || typeof apiKey !== 'string') return;
  if (typeof url !== 'string' || !url.startsWith('wss://') || !strings(refused)) return;
  if (typeof topics !== 'object' || topics === null) return;
  const serves = new Map<string, string[]>();
  for (const [page, channels] of Object.entries(topics)) {
    if (!strings(channels)) return;
    for (const channel of channels) serves.set(channel, [...(serves.get(channel) ?? []), page]);
  }
  return { token, exp, url, apiKey, serves, refused };
}

/** One telling per page topic each 3 seconds, every pending kind kept. */
export class Pacer {
  readonly #last = new Map<string, number>();
  readonly #pending = new Map<string, Set<Kind>>();
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  readonly #tell: (page: string, kind: Kind) => void;

  constructor(tell: (page: string, kind: Kind) => void) {
    this.#tell = tell;
  }

  add(page: string, kind: Kind): void {
    const pending = this.#pending.get(page);
    if (pending !== undefined) {
      pending.add(kind);
      return;
    }
    const since = Date.now() - (this.#last.get(page) ?? Number.NEGATIVE_INFINITY);
    if (since >= PACE_MS) {
      this.#flush(page, [kind]);
      return;
    }
    this.#pending.set(page, new Set([kind]));
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      const kinds = this.#pending.get(page) ?? [];
      this.#pending.delete(page);
      this.#flush(page, kinds);
    }, PACE_MS - since);
    this.#timers.add(timer);
  }

  #flush(page: string, kinds: Iterable<Kind>): void {
    this.#last.set(page, Date.now());
    for (const kind of kinds) this.#tell(page, kind);
  }

  stop(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
  }
}
