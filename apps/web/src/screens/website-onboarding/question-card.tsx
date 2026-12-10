// SPDX-License-Identifier: AGPL-3.0-only
//
// Website questions use the shared questionnaire cards, with immediate link feedback and the
// released style examples. Show rules and fallback visibility stay in the shared rules module.

import { useState, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type {
  WebsiteDefinition,
  WebsiteQuestion,
} from '../../../../../packages/core-records/src/voice/website-definition.ts';
import {
  websiteAnswered,
  websiteLinkValid,
} from '../../../../../packages/core-records/src/voice/website-rules.ts';
import { QuestionCard, type QuestionCardProps } from '../brand-voice/question-card.tsx';
import type { WebsiteOffer } from './model.ts';
import { StyleExamples } from './style-examples.tsx';

export interface WebsiteQuestionCardProps extends Omit<
  QuestionCardProps,
  'definition' | 'question'
> {
  readonly definition: WebsiteDefinition;
  readonly question: WebsiteQuestion;
  readonly offer?: WebsiteOffer;
}

// oxlint-disable-next-line max-lines-per-function -- the shared card plus its offer and immediate link feedback
export function WebsiteQuestionCard(props: WebsiteQuestionCardProps): ReactElement {
  const { question, answers } = props;
  const [filledFrom, setFilledFrom] = useState<WebsiteOffer['from'] | null>(null);
  const offer = props.offer;
  const offered =
    offer !== undefined && offer.code === question.code && !websiteAnswered(answers[question.code]);
  const main = answers[question.code]?.main;
  const invalid =
    question.linkHosts.length > 0 &&
    typeof main === 'string' &&
    main.trim() !== '' &&
    !websiteLinkValid(main, question.linkHosts);
  return (
    <div className="stack" data-website-question={question.code}>
      {offered ? (
        <div className="stack" data-website-offer>
          <p>{offer.text}</p>
          {websiteAnswered(offer.value) ? (
            <Button
              disabled={props.disabled}
              onClick={() => {
                if (props.disabled) return;
                setFilledFrom(offer.from);
                props.onChange(offer.value);
              }}
            >
              Use this
            </Button>
          ) : null}
        </div>
      ) : null}
      {filledFrom === null ? null : (
        <p className="field__hint">
          Filled from your{' '}
          {filledFrom
            .map((source) => (source === 'brand_voice' ? 'brand voice' : 'website'))
            .join(' and ')}{' '}
          {filledFrom.length === 1 ? 'answer' : 'answers'}.
        </p>
      )}
      <QuestionCard
        {...props}
        onChange={(answer) => {
          setFilledFrom(null);
          props.onChange(answer);
        }}
      />
      {invalid ? (
        <p className="field__error" role="alert">
          Use a Google Drive, Dropbox, OneDrive or SharePoint link.
        </p>
      ) : null}
      {question.sourceId === 'w-look-style' ? <StyleExamples /> : null}
    </div>
  );
}
