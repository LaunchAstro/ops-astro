// SPDX-License-Identifier: AGPL-3.0-only
//
// The form's own questions, up to ten, in the order a visitor meets them (#4206). A question's
// key is made once and stays with it, so its answers stay together when its words change.

import type { ReactElement } from 'react';
import { Button, Checkbox, IconButton, Select, TextField } from '@launchastro/ui';
import type { FormContent, FormQuestion } from '../../../../../packages/core-wire/src/index.ts';
import type { Beside } from './form-draft.ts';

const MOST = 10;
const KINDS = [
  { value: 'short', label: 'Short text' },
  { value: 'long', label: 'Long text' },
  { value: 'choice', label: 'One from a list' },
] as const satisfies readonly { readonly value: FormQuestion['kind']; readonly label: string }[];

const newQuestion = (): FormQuestion => ({
  key: `q_${crypto.randomUUID().slice(0, 8)}`,
  label: '',
  kind: 'short',
  required: false,
  private: false,
  choices: [],
});

interface QuestionsProps {
  readonly questions: readonly FormQuestion[];
  readonly beside: Beside;
  readonly manage: boolean;
  readonly set: (next: Partial<FormContent>) => void;
}

/** The questions with the one at `at` a place up or down. */
function moved(questions: readonly FormQuestion[], at: number, by: -1 | 1): FormQuestion[] {
  const next = [...questions];
  next.splice(at + by, 0, ...next.splice(at, 1));
  return next;
}

export function QuestionFields(props: QuestionsProps): ReactElement {
  const { questions, manage } = props;
  const set = (next: readonly FormQuestion[]): void => {
    props.set({ questions: next });
  };
  return (
    <fieldset className="forms__group" data-forms="questions">
      <legend className="field__label">Questions of your own</legend>
      <p className="forms__fact" role="note">
        Don’t ask for health details, card numbers or passwords.
      </p>
      {questions.map((question, at) => (
        <Question
          key={question.key}
          question={question}
          at={at}
          last={at === questions.length - 1}
          manage={manage}
          beside={props.beside}
          change={(next) => {
            set(questions.map((one, index) => (index === at ? { ...one, ...next } : one)));
          }}
          move={(by) => {
            set(moved(questions, at, by));
          }}
          remove={() => {
            set(questions.filter((_, index) => index !== at));
          }}
        />
      ))}
      {manage ? (
        <div>
          <Button
            icon="plus"
            disabled={questions.length >= MOST}
            reason="A form has ten questions of its own at the most."
            onClick={() => {
              set([...questions, newQuestion()]);
            }}
          >
            Add a question
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}

interface QuestionProps {
  readonly question: FormQuestion;
  readonly at: number;
  readonly last: boolean;
  readonly manage: boolean;
  readonly beside: Beside;
  readonly change: (next: Partial<FormQuestion>) => void;
  readonly move: (by: -1 | 1) => void;
  readonly remove: () => void;
}

function Question(props: QuestionProps): ReactElement {
  const { question, at, change, manage } = props;
  const field = `questions.${String(at)}`;
  return (
    <div
      className="forms__question-box"
      role="group"
      aria-label={`Question ${String(at + 1)}`}
      data-field={field}
    >
      <TextField
        label={`Question ${String(at + 1)}`}
        value={question.label}
        maxLength={200}
        disabled={!manage}
        error={props.beside(`${field}.label`).error}
        onChange={(label) => {
          change({ label });
        }}
      />
      <Select
        label="Kind of answer"
        options={KINDS}
        value={question.kind}
        disabled={!manage}
        onChange={(kind) => {
          change({ kind: kind as FormQuestion['kind'] });
        }}
      />
      {question.kind === 'choice' ? (
        <TextField
          label="Choices, one on each line"
          value={question.choices.join('\n')}
          multiline
          disabled={!manage}
          hint="Two at least."
          error={props.beside(`${field}.choices`).error}
          onChange={(text) => {
            change({ choices: text === '' ? [] : text.split('\n') });
          }}
        />
      ) : null}
      <Marks question={question} manage={manage} change={change} />
      {manage ? <Order {...props} /> : null}
    </div>
  );
}

const PRIVATE = 'Private: only those who may see money matters read the answer';

function Marks(props: Pick<QuestionProps, 'question' | 'manage' | 'change'>): ReactElement {
  const { question, manage, change } = props;
  return (
    <>
      <div className="forms__tick">
        <Checkbox
          label="Must be answered"
          checked={question.required}
          disabled={!manage}
          onChange={(required) => {
            change({ required });
          }}
        />
        <span aria-hidden="true">Must be answered</span>
      </div>
      <div className="forms__tick">
        <Checkbox
          label={PRIVATE}
          checked={question.private}
          disabled={!manage}
          onChange={(own) => {
            change({ private: own });
          }}
        />
        <span aria-hidden="true">{PRIVATE}</span>
      </div>
    </>
  );
}

function Order(props: QuestionProps): ReactElement {
  const { label } = props.question;
  const named = label === '' ? `question ${String(props.at + 1)}` : label;
  return (
    <div className="forms__acts">
      <IconButton
        icon="angle-small-up"
        label={`Move up: ${named}`}
        disabled={props.at === 0}
        onClick={() => {
          props.move(-1);
        }}
      />
      <IconButton
        icon="angle-small-down"
        label={`Move down: ${named}`}
        disabled={props.last}
        onClick={() => {
          props.move(1);
        }}
      />
      <IconButton icon="trash" tone="danger" label={`Remove: ${named}`} onClick={props.remove} />
    </div>
  );
}
