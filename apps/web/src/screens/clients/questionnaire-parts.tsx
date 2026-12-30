// SPDX-License-Identifier: AGPL-3.0-only
//
// What the two questionnaires on a client's card draw alike, read only: the progress by section,
// the submitted dates, and the answered questions by section in the questionnaire's own words,
// each answer with its earlier values, who changed it and when. Used by the brand voice section
// (`brand-voice-section.tsx`) and the website section (`website-section.tsx`). Nothing here reads
// the server or writes, and it draws no box, button or link.
//
// Each submission is drawn by `SubmittedLine`, the one place a mark a submission gains is drawn.
// A section waits with nothing drawn, and stops asking once refused, by `drawsNothing` and
// `refusedReader`, so a reader the server refuses is shown no sign of either form.

import type { ReactElement, ReactNode } from 'react';
import type {
  RecordFieldChangeView,
  VoiceAnswerView,
  VoiceProgressView,
  VoiceSubmissionView,
} from '../../../../../packages/core-wire/src/index.ts';
import type { VoiceDefinition } from '../../../../../packages/core-records/src/voice/definition.ts';
import {
  choicesFor,
  hasVoiceAnswer,
  voiceQuestion,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import type { CallResult } from '../../operations/client.ts';

/** The form's name in the marks its section carries: `data-website-progress`, for one. */
export type CardForm = 'brand-voice' | 'website';
type History = Readonly<Record<string, readonly RecordFieldChangeView[]>>;

/** What both forms' `questionnaire.get` answers carry, as far as the card draws them. */
export interface CardQuestionnaire {
  readonly version: string;
  readonly answers: Readonly<Record<string, VoiceAnswerView>>;
  readonly progress: VoiceProgressView;
  readonly submissions: readonly VoiceSubmissionView[];
  /** Each answer's earlier values, when the read asked for them. */
  readonly history?: History;
}

const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });
const WHEN = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });

/** An answer with no questionnaire, progress or answers in it is not drawn as one. */
export function questionnaireOrUnavailable<T extends { readonly questionnaire: CardQuestionnaire }>(
  answer: CallResult<T>,
): CallResult<T> {
  if (!('ok' in answer)) return answer;
  const held = (answer.value as Partial<T>).questionnaire;
  if (
    typeof held?.answers === 'object' &&
    held.answers !== null &&
    Array.isArray(held.progress?.sections) &&
    Array.isArray(held.submissions)
  ) {
    return answer;
  }
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

/** One value of an answer in words: a choice's own text, or what the client typed. */
function wordsOf(
  definition: VoiceDefinition,
  code: string,
  answers: VoiceAnswers,
  value: string,
): string {
  const choice = choicesFor(definition, answers, code).find((option) => option.code === value);
  return choice?.text ?? value;
}

/** An answer as one line: its main value or values, then its follow-up and note. */
function answerText(
  definition: VoiceDefinition,
  code: string,
  answers: VoiceAnswers,
  answer: unknown,
): string {
  if (answer === null || answer === undefined || typeof answer !== 'object') return 'not set';
  const { main, followup, note } = answer as Partial<VoiceAnswerView>;
  const values = Array.isArray(main) ? main : typeof main === 'string' && main !== '' ? [main] : [];
  const parts = [
    values.map((value: string) => wordsOf(definition, code, answers, value)).join(', '),
  ];
  if (typeof followup === 'string' && followup.trim() !== '') parts.push(followup);
  if (typeof note === 'string' && note.trim() !== '') parts.push(`Note: ${note}`);
  const text = parts.filter((part) => part !== '').join('; ');
  return text === '' ? 'blank' : text;
}

/** Who made a change: the person's name, or an agent or the system. */
const byWhom = (change: RecordFieldChangeView): string =>
  change.by ?? (change.byKind === 'agent' ? 'an agent' : 'the system');

function AnswerHistory(props: {
  readonly definition: VoiceDefinition;
  readonly code: string;
  readonly answers: VoiceAnswers;
  readonly changes: readonly RecordFieldChangeView[];
}): ReactElement | null {
  if (props.changes.length === 0) return null;
  const { code, answers, definition } = props;
  return (
    <details data-answer-history>
      <summary>{`Changes (${String(props.changes.length)})`}</summary>
      <ul className="clbook__list">
        {props.changes.map((change) => (
          <li key={`${change.at}-${answerText(definition, code, answers, change.to)}`}>
            {`${answerText(definition, code, answers, change.from)} to ${answerText(definition, code, answers, change.to)}, `}
            {`by ${byWhom(change)}, ${WHEN.format(new Date(change.at))}`}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One submission's line: when it was submitted and, for a copied one, when it was copied. */
function SubmittedLine(props: { readonly submission: VoiceSubmissionView }): ReactElement {
  const { submittedAt, copiedAt } = props.submission;
  const submitted = `Submitted ${DAY.format(new Date(submittedAt))}`;
  // `copiedAt` is null for a submission made here.
  if (typeof copiedAt !== 'string') return <li>{submitted}</li>;
  const copied = `copied from the old questionnaire on ${DAY.format(new Date(copiedAt))}`;
  return <li>{`${submitted}, ${copied}`}</li>;
}

function Submissions(props: {
  readonly form: CardForm;
  readonly submissions: readonly VoiceSubmissionView[];
}): ReactElement {
  if (props.submissions.length === 0) {
    return (
      <p className="card__sub" {...{ [`data-${props.form}-submissions`]: true }}>
        Not submitted yet.
      </p>
    );
  }
  return (
    <ul className="clbook__list" {...{ [`data-${props.form}-submissions`]: true }}>
      {props.submissions.map((submission) => (
        <SubmittedLine key={submission.submissionId} submission={submission} />
      ))}
    </ul>
  );
}

function Progress(props: {
  readonly form: CardForm;
  readonly progress: VoiceProgressView;
}): ReactElement {
  const { progress } = props;
  return (
    <>
      <p {...{ [`data-${props.form}-progress`]: true }}>
        {`${String(progress.answered)} of ${String(progress.total)} answered`}
      </p>
      <ul className="clbook__list">
        {progress.sections.map((one) => (
          <li data-voice-progress={one.section} key={one.section}>
            {`${one.section}: ${String(one.answered)} of ${String(one.total)}`}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Each section's answered questions, in the questionnaire's order, folded away until opened. */
function AnswersBySection(props: {
  readonly definition: VoiceDefinition;
  readonly answers: VoiceAnswers;
  readonly history: History;
}): ReactElement {
  const { answers, history, definition } = props;
  return (
    <>
      {definition.sections.map((section) => {
        const codes = section.questionCodes.filter((code) =>
          hasVoiceAnswer(Object.hasOwn(answers, code) ? answers[code] : undefined),
        );
        if (codes.length === 0) return null;
        return (
          <details data-voice-answers={section.title} key={section.title}>
            <summary>{`${section.title} (${String(codes.length)})`}</summary>
            <dl className="clbook__answers">
              {codes.map((code) => (
                <div data-question={code} key={code}>
                  <dt className="clbook__question">
                    {voiceQuestion(definition, code)?.prompt ?? code}
                  </dt>
                  <dd className="clbook__fact">
                    <span>{answerText(definition, code, answers, answers[code])}</span>
                    <AnswerHistory
                      definition={definition}
                      code={code}
                      answers={answers}
                      changes={Object.hasOwn(history, code) ? (history[code] ?? []) : []}
                    />
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        );
      })}
    </>
  );
}

/** The server refused this reader. "Too busy" passes, so it is no refusal of the person. */
export const refusedReader = (state: ReadState<unknown>): boolean =>
  state.outcome === 'denied' && state.refusal.code !== 'QUOTA_EXCEEDED';

/** Nothing is drawn, no heading either, until the server has once answered, or when it refuses. */
export const drawsNothing = (state: ReadState<unknown>): boolean =>
  state.outcome === 'denied' || (state.outcome === 'loading' && state.previous === null);

/** One form on the card: `none` before any answer or submit, else progress, dates and answers. */
export function QuestionnaireBody(props: {
  readonly form: CardForm;
  readonly questionnaire: CardQuestionnaire;
  readonly definition: VoiceDefinition;
  /** What the section says before the client has answered or submitted anything. */
  readonly none: string;
  /** Drawn between the progress and the submitted dates. */
  readonly children?: ReactNode;
  /** Drawn after the answers. Null for nothing kept beside them, and `none` may then be said. */
  readonly beside?: ReactNode;
}): ReactElement {
  const { form, questionnaire, beside = null } = props;
  const answers = questionnaire.answers as VoiceAnswers;
  const answered = Object.values(answers).some((answer) => hasVoiceAnswer(answer));
  if (!answered && questionnaire.submissions.length === 0 && beside === null) {
    return (
      <p className="card__sub" {...{ [`data-${form}-empty`]: true }}>
        {props.none}
      </p>
    );
  }
  return (
    <>
      <Progress form={form} progress={questionnaire.progress} />
      {props.children}
      <Submissions form={form} submissions={questionnaire.submissions} />
      <AnswersBySection
        definition={props.definition}
        answers={answers}
        history={questionnaire.history ?? {}}
      />
      {beside}
    </>
  );
}
