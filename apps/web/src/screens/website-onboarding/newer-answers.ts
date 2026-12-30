// SPDX-License-Identifier: AGPL-3.0-only
//
// Which waiting answers a read has met with somebody else's (#3356). A waiting answer knows what
// it was typed over and what this page has sent for it since; any other answer a read brings is
// news, and until the person chooses the waiting one is not sent over it. The same answer is no
// question. A read asked for before this page's own save landed cannot say which came last, so it
// neither asks nor lets go: the next read does. The brand voice form asks the same way (#3986).

import type { VoiceDefinition } from '../../../../../packages/core-records/src/voice/definition.ts';
import {
  valuesOf,
  voiceQuestion,
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import { NO_ANSWER, type PendingAnswer } from './drafts.ts';

/** A waiting answer, and each saved one that is no news to it. Both forms' queues hold these. */
export type Waiting = Pick<PendingAnswer, 'answer' | 'over'>;

/** The saved answers a read brought, and when it was asked for (`moment`). */
export interface SavedRead {
  readonly answers: VoiceAnswers;
  readonly asked: number;
}

/** An answer this page saved, and when it landed on this tab's own count (`moment`). */
export interface Landed {
  readonly answer: VoiceAnswer;
  readonly at: number;
}

export class NewerAnswers {
  /** The questions whose save is on its way: its answer decides, so nothing is asked meanwhile. */
  readonly out = new Set<string>();
  readonly #waiting: () => ReadonlyMap<string, Waiting>;
  readonly #definition: VoiceDefinition | undefined;
  readonly #news = new Map<string, VoiceAnswer>();
  readonly #landed = new Map<string, Landed>();
  #read: SavedRead | null = null;

  constructor(
    waiting: () => ReadonlyMap<string, Waiting>,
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
    for (const [code, { over }] of this.#waiting()) {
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
  sent<T extends Waiting>(code: string, held: T): T {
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
    const held = this.#waiting().get(code);
    if (theirs === undefined || held === undefined) return undefined;
    return this.#same(code, theirs, held.answer) ? undefined : theirs;
  }

  /** `standing`, once the page can say it is the later one: what the person is asked about. */
  asked(code: string): VoiceAnswer | undefined {
    return this.out.has(code) || this.#ownIsLater(code) ? undefined : this.standing(code);
  }
}

/** Each question by its words and the section it is in. */
export const questionWords = (
  definition: VoiceDefinition,
  codes: readonly string[],
  sectionTitle: (title: string) => string = (title) => title,
): readonly string[] =>
  codes.map((code) => {
    const prompt = voiceQuestion(definition, code)?.prompt ?? code;
    const section = definition.sections.find((each) => each.questionCodes.includes(code));
    return `“${prompt}”${section === undefined ? '' : ` in ${sectionTitle(section.title)}`}`;
  });

/** The questions to choose at, by their words and section; null when there are none. */
export function chooseWords(
  definition: VoiceDefinition,
  codes: readonly string[],
  sectionTitle?: (title: string) => string,
): string | null {
  if (codes.length === 0) return null;
  const named = questionWords(definition, codes, sectionTitle);
  return `Choose which answer to keep for ${named.join('; ')}. Then try again.`;
}

/** Said beside a section with answers still to choose; null when it has none. */
export function changedWords(count: number): string | null {
  if (count === 0) return null;
  return count === 1
    ? '1 answer was changed elsewhere before yours was saved. Open this section to choose which one to keep.'
    : `${String(count)} answers were changed elsewhere before yours were saved. Open this section to choose which ones to keep.`;
}
