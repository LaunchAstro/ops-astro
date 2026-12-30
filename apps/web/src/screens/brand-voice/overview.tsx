// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire's first page: the welcome with the collection statement, each section with
// how long it takes and how far the client is, and the submit. A submit needs 80 percent of
// the questions answered; until then it says how many more, and the button waits. Submitting
// locks nothing: the client can change an answer and submit again.

import type { ReactElement, ReactNode } from 'react';
import { Banner, Button, Card, Meter } from '@launchastro/ui';
import type { VoiceReadiness } from '../../../../../packages/core-records/src/voice/rules.ts';
import { COLLECTION_STATEMENT, sectionNote, sectionTitle, submittedOn } from './labels.ts';

export interface SectionLine {
  readonly title: string;
  readonly answered: number;
  readonly total: number;
  readonly minutes: number;
  /** Said when somebody else changed answers here before this person's were saved. */
  readonly changed: string | null;
}

export interface OverviewProps {
  readonly sections: readonly SectionLine[];
  readonly readiness: VoiceReadiness;
  /** When the newest submission was made, or null before the first. */
  readonly submittedAt: string | null;
  /** False on a preview: nothing here can be pressed. */
  readonly writes: boolean;
  readonly submitting: boolean;
  readonly submitFailure: string | null;
  /** What is still being checked of the client's files: said beside the submit, never in its way. */
  readonly files?: ReactNode;
  readonly onOpen: (index: number) => void;
  readonly onSubmit: () => void;
}

const questions = (count: number): string => (count === 1 ? 'question' : 'questions');

function Submit(props: OverviewProps): ReactElement {
  const { readiness } = props;
  return (
    <Card title="Submit your answers">
      <div className="stack">
        {props.submittedAt === null ? null : (
          <p data-voice-submitted>
            Submitted on {submittedOn(props.submittedAt)}. You can keep changing your answers and
            submit again.
          </p>
        )}
        <p data-voice-ready={readiness.ready ? 'ready' : 'not-ready'}>
          {readiness.ready
            ? `${String(readiness.answered)} of ${String(readiness.total)} answered: ready to submit.`
            : `Answer ${String(readiness.remaining)} more ${questions(readiness.remaining)} to submit: ${String(readiness.required)} of the ${String(readiness.total)} are needed.`}
        </p>
        {props.files}
        {props.submitFailure === null ? null : (
          <Banner tone="bad" lead="Not submitted.">
            {props.submitFailure}
          </Banner>
        )}
        <div className="form__actions">
          <span data-voice-submit>
            <Button
              variant="primary"
              disabled={!props.writes || !readiness.ready}
              busy={props.submitting ? 'Submitting' : undefined}
              onClick={props.onSubmit}
            >
              {props.submittedAt === null ? 'Submit' : 'Submit again'}
            </Button>
          </span>
        </div>
      </div>
    </Card>
  );
}

export function Overview(props: OverviewProps): ReactElement {
  return (
    <div className="stack">
      <Card title="Your brand voice">
        <p data-voice-statement>{COLLECTION_STATEMENT}</p>
      </Card>
      <ol className="stack" aria-label="Sections">
        {props.sections.map((section, index) => (
          <li key={section.title} data-voice-section={section.title}>
            <Card
              title={sectionTitle(section.title)}
              sub={`${sectionNote(section.title)} · about ${String(section.minutes)} min`}
              actions={
                <span data-voice-open>
                  <Button
                    onClick={() => {
                      props.onOpen(index);
                    }}
                  >
                    {section.answered === 0 ? 'Start' : 'Continue'}
                  </Button>
                </span>
              }
            >
              <Meter
                label={`${sectionTitle(section.title)} answered`}
                value={section.answered}
                max={section.total}
              />
              <p data-voice-progress>
                {section.answered} of {section.total} answered
              </p>
              {section.changed === null ? null : <p data-voice-undecided>{section.changed}</p>}
            </Card>
          </li>
        ))}
      </ol>
      <Submit {...props} />
    </div>
  );
}
