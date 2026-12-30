// SPDX-License-Identifier: AGPL-3.0-only

import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import type { OperationsClient } from '../../operations/client.ts';
import type { PendingWrite } from '../../session/pending-writes.ts';

export const SAVE_PAUSE_MS = 650;
export interface Queued {
  readonly answer: VoiceAnswer;
  readonly edit: number;
}
/** Sends one answer; a sign-out's drain passes its deadline's signal. */
export type Save = (code: string, queued: Queued, signal?: AbortSignal) => Promise<void>;

const turns = new WeakMap<OperationsClient, Map<string, Promise<unknown>>>();
/** One question's sends one after another, whichever page of this tab began them. */
export async function inTurn<T>(
  client: OperationsClient,
  key: string,
  send: () => Promise<T>,
): Promise<T> {
  const mine = turns.get(client) ?? new Map<string, Promise<unknown>>();
  turns.set(client, mine);
  const before = mine.get(key);
  const turn = before === undefined ? send() : before.then(send, send);
  mine.set(key, turn);
  try {
    return await turn;
  } finally {
    if (mine.get(key) === turn) mine.delete(key);
  }
}

/** One serial queue per question, with a detached handover at sign-out. */
export class VoiceSaveQueue {
  readonly waiting = new Map<string, Queued>();
  readonly #pending = new Map<string, Queued[]>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #flights = new Map<string, Promise<void>>();
  readonly #current: () => boolean;
  save: Save;
  active = true;

  constructor(save: Save, current: () => boolean) {
    this.save = save;
    this.#current = current;
  }

  schedule(code: string, queued: Queued): void {
    if (!(this.active && this.#current())) return;
    this.waiting.set(code, queued);
    clearTimeout(this.#timers.get(code));
    this.#timers.set(
      code,
      setTimeout(() => void this.send(code), SAVE_PAUSE_MS),
    );
  }

  async send(code: string): Promise<void> {
    clearTimeout(this.#timers.get(code));
    this.#timers.delete(code);
    if (!(this.active && this.#current())) return;
    const queued = this.waiting.get(code);
    if (queued !== undefined) {
      this.waiting.delete(code);
      const pending = this.#pending.get(code) ?? [];
      pending.push(queued);
      this.#pending.set(code, pending);
    }
    const before = this.#flights.get(code);
    if (before !== undefined) return await before;
    const flight = Promise.resolve().then(async () => await this.#run(code));
    this.#flights.set(code, flight);
    try {
      await flight;
    } finally {
      if (this.#flights.get(code) === flight) this.#flights.delete(code);
    }
  }

  async #run(code: string): Promise<void> {
    while (this.active && this.#current()) {
      const next = this.#pending.get(code)?.shift();
      if (next === undefined) return;
      // Each question's writes stay ordered; different questions run together.
      // oxlint-disable-next-line no-await-in-loop
      await this.save(code, next);
    }
  }

  /** Puts away a question's waiting answer: the person took another one. */
  forget(code: string): void {
    clearTimeout(this.#timers.get(code));
    this.#timers.delete(code);
    this.waiting.delete(code);
    this.#pending.delete(code);
  }

  /** Whether this question has an answer waiting or on its way. */
  holds(code: string): boolean {
    return this.waiting.has(code) || this.#flights.has(code);
  }

  async flush(): Promise<void> {
    const codes = new Set([...this.waiting.keys(), ...this.#flights.keys()]);
    await Promise.all([...codes].map(async (code) => await this.send(code)));
  }

  stop(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.waiting.clear();
    this.#pending.clear();
  }

  /** `undecided`: a question the person has still to choose at, whose waiting answer is not sent. */
  capture(
    drafts: ReadonlyMap<string, Queued> = new Map(),
    undecided: (code: string) => boolean = () => false,
  ): PendingWrite | undefined {
    if (!(this.active && this.#current())) return undefined;
    const codes = new Set([
      ...this.waiting.keys(),
      ...this.#pending.keys(),
      ...this.#flights.keys(),
      ...drafts.keys(),
    ]);
    const held = [...codes]
      .map((code) => {
        const before = this.#flights.get(code);
        if (undecided(code)) return { code, before, values: [] };
        const values = [
          ...(this.#pending.get(code) ?? []),
          ...(this.waiting.has(code) ? [this.waiting.get(code)!] : []),
        ];
        const draft = drafts.get(code);
        // Failed saves have no timer or flight left. Capture their newest held value once.
        if (before === undefined && values.length === 0 && draft !== undefined) values.push(draft);
        return { code, before, values };
      })
      .filter(({ before, values }) => before !== undefined || values.length > 0);
    const save = this.save;
    this.stop();
    if (held.length === 0) return undefined;
    return async (signal) => {
      await Promise.all(
        held.map(async ({ code, before, values }) => {
          await before;
          for (const queued of values) {
            if (signal.aborted) return;
            // The captured values stay on the client that owned the sign-out.
            // oxlint-disable-next-line no-await-in-loop
            await save(code, queued, signal);
          }
        }),
      );
    };
  }
}
