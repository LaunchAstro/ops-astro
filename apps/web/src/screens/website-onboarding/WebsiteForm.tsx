// SPDX-License-Identifier: AGPL-3.0-only
//
// The website questionnaire's section navigation and answer form.

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Banner } from '@launchastro/ui';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { moment, type Landed } from '../brand-voice/use-voice-saves.ts';
import type { WebsiteData } from './model.ts';
import { WebsiteOverview } from './overview.tsx';
import { WebsiteSectionPage } from './section-page.tsx';
import { useWebsiteSaves, type WebsiteSaves } from './use-website-saves.ts';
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
  /** When this read was asked for, on the tab's own count (`moment`); left out, before any save. */
  readonly asked?: number;
  /** The open section, held above the read; left out, the form holds its own. */
  readonly open?: number | null;
  readonly onOpen?: (index: number | null) => void;
}

/**
 * The answers as drawn: what was read, under what this page saved since that read was asked for,
 * under what is typed and waiting. A later read shows a colleague's later answer; typing stays.
 */
function useDrawnAnswers(read: VoiceAnswers, asked: number, saves: WebsiteSaves): VoiceAnswers {
  const landed = useRef(new Map<string, Landed>());
  for (const [code, answer] of Object.entries(saves.confirmed)) {
    if (landed.current.get(code)?.answer !== answer) {
      landed.current.set(code, { answer, at: moment() });
    }
  }
  const since = [...landed.current].filter(([, { at }]) => at > asked);
  return {
    ...read,
    ...Object.fromEntries(since.map(([code, { answer }]) => [code, answer])),
    ...saves.drafts,
  };
}

/** A section drawn again after a failed read sends the answers that waited through it. */
function useResume(section: number | null, flush: () => Promise<boolean>): void {
  const first = useRef({ section, flush });
  useEffect(() => {
    if (first.current.section !== null) void first.current.flush();
  }, []);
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
  const answers = useDrawnAnswers(questionnaire.answers, props.asked ?? 0, saves);
  const [own, setOwn] = useState<number | null>(null);
  const { open = own, onOpen: setOpen = setOwn } = props;
  useResume(open, saves.flush);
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
