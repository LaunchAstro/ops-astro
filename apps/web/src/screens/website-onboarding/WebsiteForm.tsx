// SPDX-License-Identifier: AGPL-3.0-only
//
// The website questionnaire's section navigation and answer form.

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Banner, Button, SectionHead, sectionIndex } from '@launchastro/ui';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import {
  websiteQuestionShows,
  websiteReadiness,
} from '../../../../../packages/core-records/src/voice/website-rules.ts';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import { sessionGeneration, tabOwnerGeneration } from '../../session/token.ts';
import type { WebsiteData } from './model.ts';
import { websiteExport } from './model.ts';
import { FilesSummary } from './files-summary.tsx';
import { WebsiteOverview } from './overview.tsx';
import { WebsiteQuestionCard } from './question-card.tsx';
import { useWebsiteSaves } from './use-website-saves.ts';

export interface WebsiteFormProps {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly storage: Storage | null;
  readonly questionnaire: WebsiteData;
  readonly writes: boolean | null;
  readonly reload: () => void;
}
function WebsiteAnswering(props: WebsiteFormProps): ReactElement {
  const { questionnaire, client, clientId } = props;
  const writable =
    props.writes === true &&
    !questionnaire.archived &&
    questionnaire.version === WEBSITE_V1.version;
  const allowed = useRef(writable);
  allowed.current = writable;
  const live = useRef(true);
  const owner = useRef({ session: sessionGeneration(), person: tabOwnerGeneration() });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const current = () =>
    live.current &&
    owner.current.session === sessionGeneration() &&
    owner.current.person === tabOwnerGeneration();
  const saves = useWebsiteSaves({
    client,
    clientId,
    version: questionnaire.version,
    storage: props.storage,
    enabled: writable,
  });
  const [edits, setEdits] = useState<VoiceAnswers>({});
  const answers = { ...questionnaire.answers, ...saves.drafts, ...edits };
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const go = (index: number | null) => {
    void saves.flush().then(() => {
      if (current()) setOpen(index);
      return null;
    });
  };
  const act = async (submit: boolean): Promise<void> => {
    if (running.current || !current() || (submit && !allowed.current)) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      if (allowed.current && !(await saves.flush())) {
        if (current())
          setFailure(
            'Some answers are not saved. Open their sections and retry before continuing.',
          );
        return;
      }
      if (!current() || (submit && !allowed.current)) return;
      if (submit) {
        if (!websiteReadiness(WEBSITE_V1, answers).ready) return;
        const result = await client.mutate('questionnaire.submit', {
          clientId,
          form: 'website_onboarding',
        });
        if (!current() || !allowed.current) return;
        const why = describeFailure(result);
        setFailure(why);
        if (why === null) props.reload();
      } else {
        const blob = new Blob(
          [
            JSON.stringify(
              websiteExport(questionnaire.version, new Date().toISOString(), answers),
              null,
              2,
            ),
          ],
          { type: 'application/json' },
        );
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'website-answers.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } finally {
      running.current = false;
      if (current()) setBusy(false);
    }
  };
  const section = open === null ? undefined : WEBSITE_V1.sections[open];
  const mode = props.writes === null ? undefined : writable ? 'answer' : 'preview';
  return (
    <section className="page" data-screen="website-onboarding" data-website-mode={mode}>
      {props.writes === null ? null : !writable ? (
        <Banner
          tone="info"
          lead={
            questionnaire.archived || questionnaire.version !== WEBSITE_V1.version
              ? 'Read only.'
              : 'Preview.'
          }
        >
          {questionnaire.archived
            ? 'This client is archived.'
            : questionnaire.version !== WEBSITE_V1.version
              ? 'These answers use another version of the questionnaire.'
              : 'The client answers this.'}
        </Banner>
      ) : null}
      {section === undefined ? (
        <WebsiteOverview
          answers={answers}
          submittedAt={questionnaire.submissions[0]?.submittedAt ?? null}
          writes={writable}
          busy={busy}
          failure={failure}
          onOpen={go}
          onSubmit={() => void act(true)}
          onDownload={() => void act(false)}
        />
      ) : (
        <div className="stack" data-website-open-section={section.id}>
          <SectionHead index={sectionIndex((open ?? 0) + 1)} title={section.title} />
          <p>{section.intro}</p>
          {section.title === 'Your files' ? <FilesSummary answers={answers} /> : null}
          {section.questionCodes.flatMap((code) => {
            const question = WEBSITE_V1.questions.find((q) => q.code === code);
            return question === undefined || !websiteQuestionShows(WEBSITE_V1, answers, code)
              ? []
              : [
                  <WebsiteQuestionCard
                    key={code}
                    definition={WEBSITE_V1}
                    question={question}
                    answers={answers}
                    disabled={!writable || busy}
                    failure={saves.failed.get(code)}
                    {...(questionnaire.offers[code] === undefined
                      ? {}
                      : { offer: questionnaire.offers[code] })}
                    onChange={(answer) => {
                      if (!allowed.current || !current()) return;
                      setEdits((now) => ({ ...now, [code]: answer }));
                      saves.edit(code, answer);
                    }}
                    onRetry={() => saves.retry(code)}
                  />,
                ];
          })}
          <div className="form__actions">
            <span data-website-back>
              <Button disabled={busy} onClick={() => go(null)}>
                All sections
              </Button>
            </span>
            {open !== null && open + 1 < WEBSITE_V1.sections.length ? (
              <span data-website-next>
                <Button variant="primary" disabled={busy} onClick={() => go(open + 1)}>
                  Next section
                </Button>
              </span>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

/** Drafts and edited answers belong to one business, client and released version. */
export function WebsiteForm(props: WebsiteFormProps): ReactElement {
  return (
    <WebsiteAnswering
      key={`${props.client.businessKey}:${props.clientId}:${props.questionnaire.version}`}
      {...props}
    />
  );
}
