// SPDX-License-Identifier: AGPL-3.0-only
//
// One question on its section's page: its card and, where a colleague's different answer meets the
// one still waiting here, both answers for the person to choose between (#3986).

import type { ReactElement } from 'react';
import { ChangedElsewhere } from '../website-onboarding/changed-elsewhere.tsx';
import { NO_ANSWER } from '../website-onboarding/drafts.ts';
import { QuestionCard, type QuestionCardProps } from './question-card.tsx';
import type { VoiceSaves } from './use-voice-saves.ts';

export interface QuestionToAnswerProps extends Pick<
  QuestionCardProps,
  'definition' | 'question' | 'answers' | 'disabled'
> {
  readonly saves: VoiceSaves;
}

export function QuestionToAnswer(props: QuestionToAnswerProps): ReactElement {
  const { question, answers, disabled, saves } = props;
  const { code } = question;
  const other = saves.choices.get(code);
  return (
    <>
      <QuestionCard
        definition={props.definition}
        question={question}
        answers={answers}
        disabled={disabled}
        failure={saves.failed.get(code)}
        onChange={(answer) => {
          saves.edit(code, answer);
        }}
        onRetry={() => {
          saves.retry(code);
        }}
      />
      {other === undefined ? null : (
        <ChangedElsewhere
          question={question}
          mine={answers[code] ?? NO_ANSWER}
          other={other}
          disabled={disabled}
          onKeep={() => {
            saves.keep(code);
          }}
          onTake={() => {
            saves.take(code);
          }}
        />
      )}
    </>
  );
}
