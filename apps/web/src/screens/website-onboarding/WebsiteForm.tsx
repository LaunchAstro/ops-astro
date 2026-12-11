// SPDX-License-Identifier: AGPL-3.0-only
//
// The website questionnaire's section navigation and answer form.

import { useMemo, useState, type ReactElement } from 'react';
import { Banner } from '@launchastro/ui';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import type { OperationsClient } from '../../operations/client.ts';
import type { WebsiteData } from './model.ts';
import { WebsiteOverview } from './overview.tsx';
import { WebsiteSectionPage } from './section-page.tsx';
import { useWebsiteSaves } from './use-website-saves.ts';
import { useWebsiteOwner } from './use-website-owner.ts';
import { useWebsiteActions } from './use-website-actions.ts';
import { matchingSources, websiteSources } from './accepted-sources.ts';

export interface WebsiteFormProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly storage: Storage | null;
  readonly questionnaire: WebsiteData;
  readonly writes: boolean | null;
  readonly reload: () => void;
}
function HeldBanner(props: WebsiteFormProps): ReactElement | null {
  if (props.writes === null) return null;
  if (props.questionnaire.archived)
    return (
      <Banner tone="info" lead="Read only.">
        This client is archived.
      </Banner>
    );
  if (props.questionnaire.version !== WEBSITE_V1.version)
    return (
      <Banner tone="info" lead="Read only.">
        These answers use another version of the questionnaire.
      </Banner>
    );
  return props.writes ? null : (
    <Banner tone="info" lead="Preview.">
      The client answers this.
    </Banner>
  );
}
// oxlint-disable-next-line max-lines-per-function -- one questionnaire's state and its overview/section choice
function WebsiteAnswering(props: WebsiteFormProps): ReactElement {
  const { questionnaire, client, clientId } = props;
  const writable =
    props.writes === true &&
    !questionnaire.archived &&
    questionnaire.version === WEBSITE_V1.version;
  const current = useWebsiteOwner();
  const saves = useWebsiteSaves({
    client,
    grantKey: props.grantKey,
    clientId,
    version: questionnaire.version,
    storage: props.storage,
    enabled: writable,
  });
  const [edits, setEdits] = useState<VoiceAnswers>({});
  const sources = useMemo(
    () =>
      websiteSources(
        props.storage,
        client.businessKey,
        props.grantKey,
        clientId,
        questionnaire.version,
      ),
    [props.storage, client, props.grantKey, clientId, questionnaire.version],
  );
  const [accepted, setAccepted] = useState(sources.read);
  const answers = { ...questionnaire.answers, ...saves.confirmed, ...saves.drafts, ...edits };
  const [open, setOpen] = useState<number | null>(null);
  const actions = useWebsiteActions({
    client,
    clientId,
    version: questionnaire.version,
    answers,
    writable,
    current,
    flush: saves.flush,
    reload: props.reload,
  });
  const go = (index: number | null): void => {
    void saves.flush().then(() => {
      if (current()) setOpen(index);
      return null;
    });
  };
  const section = open === null ? undefined : WEBSITE_V1.sections[open];
  const mode = props.writes === null ? undefined : writable ? 'answer' : 'preview';
  return (
    <section className="page" data-screen="website-onboarding" data-website-mode={mode}>
      <HeldBanner {...props} />
      {section === undefined ? (
        <WebsiteOverview
          answers={answers}
          submittedAt={questionnaire.submissions[0]?.submittedAt ?? null}
          writes={writable}
          busy={actions.busy}
          failure={actions.failure}
          onOpen={go}
          onSubmit={actions.submit}
          onDownload={actions.download}
        />
      ) : (
        <WebsiteSectionPage
          index={open ?? 0}
          section={section}
          answers={answers}
          offers={questionnaire.offers}
          filledFrom={matchingSources(accepted, answers)}
          disabled={!writable || actions.busy}
          busy={actions.busy}
          saves={saves}
          go={go}
          onAnswer={(code, answer, from) => {
            if (!writable || !current()) return;
            setAccepted(sources.change(code, answer, from));
            setEdits((now) => ({ ...now, [code]: answer }));
            saves.edit(code, answer);
          }}
        />
      )}
    </section>
  );
}

/** Drafts and edited answers belong to one business, client and released version. */
export function WebsiteForm(props: WebsiteFormProps): ReactElement {
  return (
    <WebsiteAnswering
      key={`${props.grantKey}:${props.clientId}:${props.questionnaire.version}`}
      {...props}
    />
  );
}
