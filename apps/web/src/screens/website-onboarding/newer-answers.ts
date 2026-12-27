// SPDX-License-Identifier: AGPL-3.0-only
//
// Which waiting answers a read has met with somebody else's (#3356). A waiting answer knows what
// it was typed over and what this page has sent for it since; any other answer a read brings is
// news, and until the person chooses the waiting one is not sent over it. The same answer is no
// question. A read asked for before this page's own save landed cannot say which came last, so it
// neither asks nor lets go: the next read does.

import type { VoiceDefinition } from '../../../../../packages/core-records/src/voice/definition.ts';
import {
  valuesOf,
  voiceQuestion,
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import type { Landed } from '../brand-voice/use-voice-saves.ts';
import { NO_ANSWER, type PendingAnswer } from './drafts.ts';

/** The saved answers a read brought, and when it was asked for (`moment`). */
export interface SavedRead {
  readonly answers: VoiceAnswers;
  readonly asked: number;
}

export class NewerAnswers {
  /** The question whose save is on its way: its answer decides, so nothing is asked meanwhile. */
  out: string | null = null;
  readonly #waiting: ReadonlyMap<string, PendingAnswer>;
  readonly #definition: VoiceDefinition | undefined;
  readonly #news = new Map<string, VoiceAnswer>();
  readonly #landed = new Map<string, Landed>();
  #read: SavedRead | null = null;

  constructor(
    waiting: ReadonlyMap<string, PendingAnswer>,
    definition: VoiceDefinition | undefined,
  ) {
    this.#waiting = waiting;
    this.#definition = definition;
  }

  /** The same words and choices; ticks are the same in any order. */
  #same(code: string, one: VoiceAnswer, other: VoiceAnswer): boolean {
    const ticks =
      this.#definition !== undefined && voiceQuestion(this.#definition, code)?.kind === 'tick';
    const parts = ({ main, followup, note }: VoiceAnswer): string =>
      JSON.stringify([ticks ? valuesOf(main).toSorted() : valuesOf(main), followup, note]);
    return parts(one) === parts(other);
  }

  /** Whether this page's own save of the question landed after the last read was asked for. */
  #ownIsLater(code: string): boolean {
    return (this.#landed.get(code)?.at ?? 0) > (this.#read?.asked ?? 0);
  }

  /** Takes in a read; true when an answer held back by an earlier one may go after all. */
  learn(read: SavedRead): boolean {
    if (this.#read !== null && read.asked <= this.#read.asked) return false;
    this.#read = read;
    let freed = false;
    for (const [code, { over }] of this.#waiting) {
      if (this.#ownIsLater(code)) continue;
      const saved = read.answers[code] ?? NO_ANSWER;
      if (!over.some((known) => this.#same(code, known, saved))) this.#news.set(code, saved);
      else if (this.#news.delete(code)) freed = true;
    }
    return freed;
  }

  /** The answer the page knows to be saved: what an edit begun now is typed over. */
  saved(code: string): VoiceAnswer {
    const own = this.#ownIsLater(code) ? this.#landed.get(code)?.answer : undefined;
    return own ?? this.#read?.answers[code] ?? NO_ANSWER;
  }

  /** A waiting answer as it is sent: what a read shows of it later is this page's own. */
  sent(code: string, held: PendingAnswer): PendingAnswer {
    if (held.over.some((known) => this.#same(code, known, held.answer))) return held;
    return { ...held, over: [...held.over, held.answer] };
  }

  landed(code: string, own: Landed): void {
    this.#landed.set(code, own);
  }

  /** The question's news is dealt with: its waiting answer landed, or the person chose. */
  settle(code: string): void {
    this.#news.delete(code);
  }

  /** Somebody else's different answer, which holds the waiting one back. */
  standing(code: string): VoiceAnswer | undefined {
    const theirs = this.#news.get(code);
    const held = this.#waiting.get(code);
    if (theirs === undefined || held === undefined) return undefined;
    return this.#same(code, theirs, held.answer) ? undefined : theirs;
  }

  /** `standing`, once the page can say it is the later one: what the person is asked about. */
  asked(code: string): VoiceAnswer | undefined {
    return this.out === code || this.#ownIsLater(code) ? undefined : this.standing(code);
  }
}
