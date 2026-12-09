// SPDX-License-Identifier: AGPL-3.0-only
//
// One question of the brand voice questionnaire, drawn by its kind: Yes, No or Not sure; a
// short or a one-line answer; one option picked; options ticked; a point on a 1 to 5 scale.
// The follow-up box shows when the rules module says it does, and a note can go on any answer.
// Every change goes through the rules module first (an exclusive tick clears the others, moving
// off a custom option clears its follow-up) and is handed up whole. A question whose richer
// control is not drawn yet shows what it holds, read only.

import { useId, useState, type ReactElement } from 'react';
import { Button, Card, Checkbox, Disclosure, Segmented, Select, TextField } from '@launchastro/ui';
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

const YES_NO = ['Yes', 'No', 'Not sure'].map((value) => ({ value, label: value }));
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

/** What a richer control holds, as plain text: one entry or row per line. */
const asText = (main: VoiceAnswer['main']): string =>
  valuesOf(main)
    .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
    .join('\n');

type ControlProps = QuestionCardProps & { readonly answer: VoiceAnswer };

const ignored = (): null => null;

/** A richer control drawn later: what it holds, one entry or row per line, read only. */
const StandIn = (props: { readonly answer: VoiceAnswer }): ReactElement => (
  <TextField
    label="Your answer"
    multiline
    disabled
    value={asText(props.answer.main)}
    hint="More options soon"
    onChange={ignored}
  />
);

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

function Pick(props: ControlProps & { readonly choose: (value: string) => void }): ReactElement {
  const { definition, answers, question, answer } = props;
  return (
    <Select
      label="Your answer"
      options={choicesFor(definition, answers, question.code).map((option) => ({
        value: option.code,
        label: option.text,
      }))}
      value={typeof answer.main === 'string' ? answer.main : ''}
      disabled={props.disabled}
      onChange={props.choose}
    />
  );
}

function MainControl(props: ControlProps): ReactElement {
  const { definition, question, answer, disabled } = props;
  const main = typeof answer.main === 'string' ? answer.main : '';
  const choose = (value: VoiceAnswer['main']): void => {
    props.onChange(withMain(definition, question.code, answer, value));
  };
  if (question.control.kind !== 'default') return <StandIn answer={answer} />;
  switch (question.kind) {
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
      return <Pick {...props} choose={choose} />;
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
  const followup = followupShows(definition, answers, question.code);
  return (
    <div data-question={question.code} data-kind={question.kind}>
      <Card title={question.prompt} sub={question.note === '' ? undefined : question.note}>
        <div className="stack">
          <MainControl {...props} answer={answer} />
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
