// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT'S BRAND VOICE ON THEIR RECORD, read only. It reads `questionnaire.get`
// for the client with each answer's history and draws, in the questionnaire's
// own words: no answers yet; or the progress by section, the submitted dates,
// and the answers by section, each answer with its earlier values, who changed
// it and when. The client answers; nothing here writes, so it draws no box,
// button or link that could.
//
// A reader the server refuses (`questionnaire:read` held nowhere, or not at
// this client) sees no section at all, not an empty one: the record draws on
// without it. Nor is it drawn while its first read is in flight, so a refused
// reader never sees its heading come and go. A read that did not arrive says
// so and offers to read again. Keyed on the grant like the record above it, so
// nothing of this client stays after a business or person switch.
//
// Each submission is drawn by `SubmittedLine`, the one place a mark a
// submission gains is drawn; anything kept beside the answers is drawn after
// `AnswersBySection` in `BrandVoiceBody`.

import type { ReactElement } from 'react';
import type {
  QuestionnaireGetResult,
  RecordFieldChangeView,
  VoiceAnswerView,
  VoiceSubmissionView,
} from '../../../../../packages/core-wire/src/index.ts';
import {
  VOICE_V5,
  choicesFor,
  hasVoiceAnswer,
  voiceQuestion,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/index.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';

type Questionnaire = QuestionnaireGetResult['questionnaire'];
type History = Readonly<Record<string, readonly RecordFieldChangeView[]>>;

const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });
const WHEN = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });

/** An answer with no questionnaire, progress or answers in it is not drawn as one. */
function questionnaireOrUnavailable(
  answer: CallResult<QuestionnaireGetResult>,
): CallResult<QuestionnaireGetResult> {
  if (!('ok' in answer)) return answer;
  const held = (answer.value as Partial<QuestionnaireGetResult>).questionnaire;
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
function wordsOf(code: string, answers: VoiceAnswers, value: string): string {
  const choice = choicesFor(VOICE_V5, answers, code).find((option) => option.code === value);
  return choice?.text ?? value;
}

/** An answer as one line: its main value or values, then its follow-up and note. */
function answerText(code: string, answers: VoiceAnswers, answer: unknown): string {
  if (answer === null || answer === undefined || typeof answer !== 'object') return 'not set';
  const { main, followup, note } = answer as Partial<VoiceAnswerView>;
  const values = Array.isArray(main) ? main : typeof main === 'string' && main !== '' ? [main] : [];
  const parts = [values.map((value: string) => wordsOf(code, answers, value)).join(', ')];
  if (typeof followup === 'string' && followup.trim() !== '') parts.push(followup);
  if (typeof note === 'string' && note.trim() !== '') parts.push(`Note: ${note}`);
  const text = parts.filter((part) => part !== '').join('; ');
  return text === '' ? 'blank' : text;
}

/** Who made a change: the person's name, or an agent or the system. */
const byWhom = (change: RecordFieldChangeView): string =>
  change.by ?? (change.byKind === 'agent' ? 'an agent' : 'the system');

function AnswerHistory(props: {
  readonly code: string;
  readonly answers: VoiceAnswers;
  readonly changes: readonly RecordFieldChangeView[];
}): ReactElement | null {
  if (props.changes.length === 0) return null;
  const { code, answers } = props;
  return (
    <details data-answer-history>
      <summary>{`Changes (${String(props.changes.length)})`}</summary>
      <ul className="clbook__list">
        {props.changes.map((change) => (
          <li key={`${change.at}-${answerText(code, answers, change.to)}`}>
            {`${answerText(code, answers, change.from)} to ${answerText(code, answers, change.to)}, `}
            {`by ${byWhom(change)}, ${WHEN.format(new Date(change.at))}`}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One submission's line: when it was submitted. */
function SubmittedLine(props: { readonly submission: VoiceSubmissionView }): ReactElement {
  return <li>{`Submitted ${DAY.format(new Date(props.submission.submittedAt))}`}</li>;
}

function Submissions(props: {
  readonly submissions: readonly VoiceSubmissionView[];
}): ReactElement {
  if (props.submissions.length === 0) {
    return (
      <p className="card__sub" data-brand-voice-submissions>
        Not submitted yet.
      </p>
    );
  }
  return (
    <ul className="clbook__list" data-brand-voice-submissions>
      {props.submissions.map((submission) => (
        <SubmittedLine key={submission.submissionId} submission={submission} />
      ))}
    </ul>
  );
}

function Progress(props: { readonly progress: Questionnaire['progress'] }): ReactElement {
  const { progress } = props;
  return (
    <>
      <p data-brand-voice-progress>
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
  readonly answers: VoiceAnswers;
  readonly history: History;
}): ReactElement {
  const { answers, history } = props;
  return (
    <>
      {VOICE_V5.sections.map((section) => {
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
                    {voiceQuestion(VOICE_V5, code)?.prompt ?? code}
                  </dt>
                  <dd className="clbook__fact">
                    <span>{answerText(code, answers, answers[code])}</span>
                    <AnswerHistory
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

function BrandVoiceBody(props: { readonly questionnaire: Questionnaire }): ReactElement {
  const { questionnaire } = props;
  const answers = questionnaire.answers as VoiceAnswers;
  const answered = Object.values(answers).some((answer) => hasVoiceAnswer(answer));
  if (!answered && questionnaire.submissions.length === 0) {
    return (
      <p className="card__sub" data-brand-voice-empty>
        No brand voice answers yet.
      </p>
    );
  }
  return (
    <>
      <Progress progress={questionnaire.progress} />
      <Submissions submissions={questionnaire.submissions} />
      <AnswersBySection answers={answers} history={questionnaire.history ?? {}} />
    </>
  );
}

export function BrandVoiceSection(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}): ReactElement | null {
  const { client, clientId } = props;
  const { state, reload } = useRead<QuestionnaireGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      questionnaireOrUnavailable(
        await client.read<QuestionnaireGetResult>('questionnaire.get', {
          clientId,
          history: true,
        }),
      ),
    deps: [client, clientId],
  });
  if (state.outcome === 'denied') return null;
  if (state.outcome === 'loading' && state.previous === null) return null;
  return (
    <section className="clbook__voice" aria-label="Brand voice" data-brand-voice>
      <h3 className="card__title">Brand voice</h3>
      <RecordState state={state} subject="brand voice" onRetry={reload} keep>
        {({ questionnaire }) => <BrandVoiceBody questionnaire={questionnaire} />}
      </RecordState>
    </section>
  );
}
