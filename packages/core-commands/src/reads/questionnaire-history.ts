// SPDX-License-Identifier: AGPL-3.0-only
//
// The earlier values of a questionnaire's answers, for `questionnaire.get` sent with `history`:
// one reading for the brand voice and the website onboarding forms.

import { fieldHistoryOf, type TenantQuery } from '../../../core-records/src/index.ts';
import type { RecordFieldChangeView } from '../../../core-wire/src/index.ts';

export type AnswerHistory = Readonly<Record<string, readonly RecordFieldChangeView[]>>;

/** The answers as read, with the record and revision they were read at. */
interface HeldAnswers {
  readonly recordId: string | null;
  readonly revision: number | null;
  readonly answers: Readonly<Record<string, unknown>>;
}

/**
 * Each held answer's earlier values, keyed by question code in the order of `codes`, from the
 * changes up to the revision the answers were read at, so no change newer than the answers shows.
 * With `namedOnly`, a name shows on that actor's changes alone.
 */
export async function answerHistory(
  tx: TenantQuery,
  held: HeldAnswers,
  codes: readonly string[],
  namedOnly: string | undefined,
): Promise<AnswerHistory> {
  const answered = codes.filter((code) => Object.hasOwn(held.answers, code));
  if (held.recordId === null || held.revision === null || answered.length === 0) return {};
  const changes = await fieldHistoryOf(tx, held.recordId, answered, held.revision, namedOnly);
  return Object.fromEntries(answered.map((code) => [code, changes.get(code) ?? []]));
}
