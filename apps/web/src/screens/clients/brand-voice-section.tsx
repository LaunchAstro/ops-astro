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
// Beside the progress, the Scaling Roadmap score from section five (or how many of its questions
// are left), with the way to the results page the client sees.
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
  BRAND_VOICE_FORM,
  choicesFor,
  hasVoiceAnswer,
  questionnaireRelease,
  voiceQuestion,
  type VoiceAnswers,
  type VoiceDefinition,
} from '../../../../../packages/core-records/src/voice/index.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { RoadmapDoor, roadmapOf } from '../brand-voice/RoadmapResults.tsx';
import { ReferencesSection } from '../brand-voice/references/Screen.tsx';
import { AiPermission } from '../brand-voice/AiPermission.tsx';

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

/**
 * The release the client is on, as the answer names it. One this build does not hold draws its
 * answers by question code, in one section.
 */
function definitionOf(questionnaire: Questionnaire): VoiceDefinition {
  const release = questionnaireRelease(BRAND_VOICE_FORM, questionnaire.version);
  if (release !== undefined) return release.definition;
  const questionCodes = Object.keys(questionnaire.answers);
  return {
    version: questionnaire.version,
    questions: [],
    sections: [{ title: 'Answers', questionCodes }],
  };
}

function BrandVoiceBody(props: { readonly questionnaire: Questionnaire }): ReactElement {
  const { questionnaire } = props;
  const answers = questionnaire.answers as VoiceAnswers;
  const answered = Object.values(answers).some((answer) => hasVoiceAnswer(answer));
  const roadmap = roadmapOf(questionnaire);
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
      {roadmap === null ? null : <RoadmapDoor score={roadmap} clientId={questionnaire.clientId} />}
      <Submissions submissions={questionnaire.submissions} />
      <AnswersBySection
        definition={definitionOf(questionnaire)}
        answers={answers}
        history={questionnaire.history ?? {}}
      />
    </>
  );
}

interface BrandVoiceSectionProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}

function QuestionnaireSection(props: BrandVoiceSectionProps): ReactElement | null {
  const { client, clientId } = props;
  const { state, reload, refresh } = useRead<QuestionnaireGetResult>({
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
  useLiveRefresh(client, props.grantKey, `questionnaire:${clientId}`, refresh);
  if (state.outcome === 'denied') return null;
  if (state.outcome === 'loading' && state.previous === null) return null;
  return (
    <section className="clbook__voice" aria-label="Brand voice" data-brand-voice>
      <h3 className="card__title">Brand voice</h3>
      <RecordState state={state} subject="brand voice" onRetry={reload} keep>
        {({ questionnaire }) => <BrandVoiceBody questionnaire={questionnaire} />}
      </RecordState>
      <ReferencesSection {...props} />
    </section>
  );
}

export function BrandVoiceSection(props: BrandVoiceSectionProps): ReactElement {
  return (
    <>
      <AiPermission {...props} readOnly compact />
      <QuestionnaireSection {...props} />
    </>
  );
}
