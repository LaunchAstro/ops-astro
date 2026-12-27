// SPDX-License-Identifier: AGPL-3.0-only
//
// The website bank supplies the eleven sections, minutes and required-answer count.

import type { ReactElement } from 'react';
import { Banner, Button, Card, Meter } from '@launchastro/ui';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import {
  websiteProgress,
  websiteReadiness,
} from '../../../../../packages/core-records/src/voice/website-rules.ts';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import { submittedOn } from '../brand-voice/labels.ts';

export interface WebsiteOverviewProps {
  readonly answers: VoiceAnswers;
  /** The questions somebody else answered while this person's answer was waiting to be saved. */
  readonly undecided: ReadonlySet<string>;
  readonly submittedAt: string | null;
  readonly writes: boolean;
  readonly busy: boolean;
  readonly failure: string | null;
  readonly onOpen: (index: number) => void;
  readonly onSubmit: () => void;
  readonly onDownload: () => void;
}
export function WebsiteOverview(props: WebsiteOverviewProps): ReactElement {
  const progress = websiteProgress(WEBSITE_V1, props.answers);
  return (
    <div className="stack">
      <Card title="Your website">
        <p>
          Agency Astro collects your answers to plan and build your website. They are kept with your
          business's record in Ops Astro, where our team reads them. You can change your answers
          after submitting. How we handle your information: agencyastro.com/privacy.
        </p>
      </Card>
      <ol className="stack" aria-label="Sections">
        {WEBSITE_V1.sections.map((section, index) => {
          const line = progress.sections[index]!;
          const choose = section.questionCodes.filter((code) => props.undecided.has(code)).length;
          return (
            <li key={section.id} data-website-section={section.id}>
              <Card
                title={section.title}
                sub={`${section.intro} · about ${String(section.minutes)} min`}
                actions={
                  <Button disabled={props.busy} onClick={() => props.onOpen(index)}>
                    {line.answered === 0 ? 'Start' : 'Continue'}
                  </Button>
                }
              >
                <Meter label={`${section.title} answered`} value={line.answered} max={line.total} />
                <p>
                  {line.answered} of {line.total} answered
                </p>
                {choose === 0 ? null : (
                  <p data-website-undecided>
                    {choose === 1
                      ? '1 answer was changed elsewhere before yours was saved. Open this section to choose which one to keep.'
                      : `${String(choose)} answers were changed elsewhere before yours were saved. Open this section to choose which ones to keep.`}
                  </p>
                )}
              </Card>
            </li>
          );
        })}
      </ol>
      <Submit {...props} />
    </div>
  );
}

function Submit(props: WebsiteOverviewProps): ReactElement {
  const readiness = websiteReadiness(WEBSITE_V1, props.answers);
  return (
    <Card title="Submit your answers">
      <div className="stack">
        {props.submittedAt === null ? null : (
          <p>
            Submitted on {submittedOn(props.submittedAt)}. You can keep changing your answers and
            submit again.
          </p>
        )}
        <p data-website-ready={readiness.ready ? 'ready' : 'not-ready'}>
          {readiness.ready
            ? 'All required answers are ready to submit.'
            : `Answer ${String(readiness.remaining)} more ${readiness.remaining === 1 ? 'question' : 'questions'} to submit: ${String(readiness.required)} are needed.`}
        </p>
        {props.failure === null ? null : (
          <Banner tone="bad" lead="Not completed.">
            {props.failure}
          </Banner>
        )}
        <div className="form__actions">
          <span data-website-submit>
            <Button
              variant="primary"
              disabled={!props.writes || !readiness.ready}
              busy={props.busy ? 'Saving' : undefined}
              onClick={props.onSubmit}
            >
              {props.submittedAt === null ? 'Submit' : 'Submit again'}
            </Button>
          </span>
          <Button disabled={props.busy} onClick={props.onDownload}>
            Download JSON
          </Button>
        </div>
      </div>
    </Card>
  );
}
