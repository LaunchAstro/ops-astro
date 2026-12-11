// SPDX-License-Identifier: AGPL-3.0-only
//
// One website section using the shared question cards and the bank's live show rules.

import type { ReactElement } from 'react';
import { Button, SectionHead, sectionIndex } from '@launchastro/ui';
import {
  WEBSITE_V1,
  type WebsiteSection,
} from '../../../../../packages/core-records/src/voice/website-definition.ts';
import { websiteQuestionShows } from '../../../../../packages/core-records/src/voice/website-rules.ts';
import type {
  VoiceAnswer,
  VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import type { WebsiteOffer } from './model.ts';
import type { WebsiteSaves } from './use-website-saves.ts';
import { FilesSummary } from './files-summary.tsx';
import { WebsiteQuestionCard } from './question-card.tsx';

interface SectionProps {
  readonly index: number;
  readonly section: WebsiteSection;
  readonly answers: VoiceAnswers;
  readonly offers: Readonly<Record<string, WebsiteOffer>>;
  readonly filledFrom: Readonly<Record<string, WebsiteOffer['from']>>;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly saves: WebsiteSaves;
  readonly onAnswer: (code: string, value: VoiceAnswer, from?: WebsiteOffer['from']) => void;
  readonly go: (index: number | null) => void;
}
function Questions(props: SectionProps): ReactElement {
  return (
    <>
      {props.section.questionCodes.flatMap((code) => {
        const question = WEBSITE_V1.questions.find((q) => q.code === code);
        if (question === undefined || !websiteQuestionShows(WEBSITE_V1, props.answers, code))
          return [];
        const offer = props.offers[code];
        const filledFrom = props.filledFrom[code];
        return [
          <WebsiteQuestionCard
            key={code}
            definition={WEBSITE_V1}
            question={question}
            answers={props.answers}
            disabled={props.disabled}
            failure={props.saves.failed.get(code)}
            {...(offer === undefined ? {} : { offer })}
            {...(filledFrom === undefined ? {} : { filledFrom })}
            onChange={(answer, from) => props.onAnswer(code, answer, from)}
            onRetry={() => props.saves.retry(code)}
          />,
        ];
      })}
    </>
  );
}
export function WebsiteSectionPage(props: SectionProps): ReactElement {
  return (
    <div className="stack" data-website-open-section={props.section.id}>
      <SectionHead index={sectionIndex(props.index + 1)} title={props.section.title} />
      <p>{props.section.intro}</p>
      {props.section.title === 'Your files' ? <FilesSummary answers={props.answers} /> : null}
      <Questions {...props} />
      <div className="form__actions">
        <span data-website-back>
          <Button disabled={props.busy} onClick={() => props.go(null)}>
            All sections
          </Button>
        </span>
        {props.index + 1 < WEBSITE_V1.sections.length ? (
          <span data-website-next>
            <Button
              variant="primary"
              disabled={props.busy}
              onClick={() => props.go(props.index + 1)}
            >
              Next section
            </Button>
          </span>
        ) : null}
      </div>
    </div>
  );
}
