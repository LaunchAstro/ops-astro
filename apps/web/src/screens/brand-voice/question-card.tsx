// SPDX-License-Identifier: AGPL-3.0-only
//
// One question of the brand voice questionnaire, drawn by its kind: Yes, No or Not sure; a
// short or a one-line answer; one option picked; options ticked; a point on a 1 to 5 scale. A
// question with a richer control draws that control instead (`controls/`): rows, lines,
// website words, a priority from earlier ticks, paragraph columns, or a searchable list. The
// card names the control it drew. The follow-up box shows when the rules module says it does
// (website words draw their own), and a note can go on any answer. Every change goes through
// the rules module first (an exclusive tick clears the others, moving off a custom option
// clears its follow-up) and is handed up whole.

import { useId, useState, type ReactElement } from 'react';
import { Button, Card, Checkbox, Disclosure, Segmented, TextField } from '@launchastro/ui';
import type {
  VoiceDefinition,
  VoiceQuestion,
} from '../../../../../packages/core-records/src/voice/definition.ts';
import {
  VOICE_CUSTOM_DETAIL_PROMPT,
  answerOf,
  choicesFor,
  followupShows,
  valuesOf,
  withMain,
  withTick,
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import { DependentPriority, ParagraphColumns, Pick, SearchablePick } from './controls/choices.tsx';
import { RepeatableLines, RepeatableRows } from './controls/repeatable.tsx';
import { YES_NO } from './controls/shared.ts';
import { WebsiteWords } from './controls/website-words.tsx';

const SCALE = ['1', '2', '3', '4', '5'].map((value) => ({ value, label: value }));

export interface QuestionCardProps {
  readonly definition: VoiceDefinition;
  readonly question: VoiceQuestion;
  readonly answers: VoiceAnswers;
  readonly disabled: boolean;
  /** Why the last save did not land, when it did not. */
  readonly failure: string | undefined;
  readonly onChange: (answer: VoiceAnswer) => void;
  readonly onRetry: () => void;
}

const emptyAnswer = (question: VoiceQuestion): VoiceAnswer => ({
  main: question.kind === 'tick' ? [] : '',
  followup: '',
  note: '',
});

type ControlProps = QuestionCardProps & { readonly answer: VoiceAnswer };

/** The control a question draws: its presentation, its richer control, or its own kind. */
const controlOf = (question: VoiceQuestion): string =>
  question.presentation ??
  (question.control.kind === 'default' ? question.kind : question.control.kind);

function Scale(props: ControlProps & { readonly choose: (value: string) => void }): ReactElement {
  const { question } = props;
  return (
    <>
      <Segmented
        label={question.prompt}
        options={SCALE}
        value={typeof props.answer.main === 'string' ? props.answer.main : ''}
        disabled={props.disabled}
        onChange={props.choose}
      />
      <p className="field__hint">
        1 is {question.options[0]?.text ?? 'one end'}, 5 is{' '}
        {question.options[1]?.text ?? 'the other'}
      </p>
    </>
  );
}

/** A question's richer control, or null when its kind decides what it draws. */
function richerControl(props: ControlProps): ReactElement | null {
  switch (props.question.control.kind) {
    case 'repeatable-text':
    case 'repeatable-fields':
      return <RepeatableRows {...props} />;
    case 'repeatable-lines':
      return <RepeatableLines {...props} />;
    case 'website-words':
      return <WebsiteWords {...props} />;
    case 'dependent-priority':
      return <DependentPriority {...props} />;
    case 'paragraph-columns':
      return <ParagraphColumns {...props} />;
    case 'conditional-text':
    case 'default':
      return props.question.presentation === 'searchable-dropdown' ? (
        <SearchablePick {...props} />
      ) : null;
  }
}

function MainControl(props: ControlProps): ReactElement {
  const { definition, question, answer, disabled } = props;
  const main = typeof answer.main === 'string' ? answer.main : '';
  const choose = (value: VoiceAnswer['main']): void => {
    props.onChange(withMain(definition, question.code, answer, value));
  };
  const richer = richerControl(props);
  if (richer !== null) return richer;
  switch (question.control.kind === 'conditional-text' ? 'yn' : question.kind) {
    case 'yn':
      return (
        <Segmented
          label={question.prompt}
          options={YES_NO}
          value={main}
          disabled={disabled}
          onChange={choose}
        />
      );
    case 'likert':
      return <Scale {...props} choose={choose} />;
    case 'pick':
      return <Pick {...props} />;
    case 'tick':
      return <Ticks {...props} />;
    case 'short':
    case 'line':
      return (
        <TextField
          label="Your answer"
          multiline={question.kind === 'short'}
          value={main}
          disabled={disabled}
          onChange={choose}
        />
      );
  }
}

function Ticks(props: ControlProps): ReactElement {
  const { definition, question, answers, answer } = props;
  const ticked = valuesOf(answer.main);
  return (
    <ul className="stack" aria-label={question.prompt}>
      {choicesFor(definition, answers, question.code).map((option) => (
        <li key={option.code} data-option={option.code}>
          <Checkbox
            label={option.text}
            checked={ticked.includes(option.code)}
            disabled={props.disabled}
            onChange={(checked) => {
              props.onChange(withTick(definition, question.code, answer, option.code, checked));
            }}
          />{' '}
          <span>{option.text}</span>
        </li>
      ))}
    </ul>
  );
}

function NoteBox(props: {
  readonly answer: VoiceAnswer;
  readonly disabled: boolean;
  readonly onChange: (answer: VoiceAnswer) => void;
}): ReactElement {
  const id = useId();
  const [open, setOpen] = useState(props.answer.note !== '');
  return (
    <div data-voice-note>
      <Disclosure label="Add a note" open={open} onToggle={setOpen} controls={id} />{' '}
      <span>Add a note</span>
      {open ? (
        <div id={id}>
          <TextField
            label="Note"
            multiline
            value={props.answer.note}
            disabled={props.disabled}
            onChange={(note) => {
              props.onChange({ ...props.answer, note });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

export function QuestionCard(props: QuestionCardProps): ReactElement {
  const { definition, question, answers } = props;
  const answer = answerOf(answers, question.code) ?? emptyAnswer(question);
  // Website words draw their own boxes on Yes, in place of the follow-up box.
  const followup =
    question.control.kind !== 'website-words' && followupShows(definition, answers, question.code);
  return (
    <div data-question={question.code} data-kind={question.kind}>
      <Card title={question.prompt} sub={question.note === '' ? undefined : question.note}>
        <div className="stack">
          <div data-voice-control={controlOf(question)}>
            <MainControl {...props} answer={answer} />
          </div>
          {followup ? (
            <div data-voice-followup>
              <TextField
                label={
                  question.followupPrompt === ''
                    ? VOICE_CUSTOM_DETAIL_PROMPT
                    : question.followupPrompt
                }
                multiline
                value={answer.followup}
                disabled={props.disabled}
                onChange={(text) => {
                  props.onChange({ ...answer, followup: text });
                }}
              />
            </div>
          ) : null}
          <NoteBox answer={answer} disabled={props.disabled} onChange={props.onChange} />
          {props.failure === undefined ? null : (
            <p className="field__error" data-save="failed">
              {props.failure}{' '}
              <Button variant="text" onClick={props.onRetry}>
                Try again
              </Button>
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
