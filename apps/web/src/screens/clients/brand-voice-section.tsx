// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT'S BRAND VOICE ON THEIR RECORD, read only. It reads `questionnaire.get`
// for the client with each answer's history and draws, in the questionnaire's
// own words: no answers yet; or the progress by section, the submitted dates,
// and the answers by section, each answer with its earlier values, who changed
// it and when. The client answers; nothing here writes, so it draws no box,
// button or link that could.
//
// A reader the server refuses (`questionnaire:read` held nowhere, or not at
// this client) sees no section at all, not an empty one: the record draws on
// without it. Nor is it drawn while its first read is in flight, so a refused
// reader never sees its heading come and go,
// and once refused it is not asked again (#3998). A read that did not arrive says
// so and offers to read again. Keyed on the grant like the record above it, so
// nothing of this client stays after a business or person switch.
//
// Beside the progress, the Scaling Roadmap score from section five (or how many of its questions
// are left), in words: the results page is the client's own, and the app refuses it to a teammate.
//
// The progress, dates and answers are drawn by `questionnaire-parts.tsx`, as the
// website section's are. After them, the answers copied from the old questionnaire
// that match no question here (`old-answers.tsx`).

import type { ReactElement } from 'react';
import type { QuestionnaireGetResult } from '../../../../../packages/core-wire/src/index.ts';
import {
  BRAND_VOICE_FORM,
  WEBSITE_ONBOARDING_FORM,
  questionnaireRelease,
  type VoiceDefinition,
} from '../../../../../packages/core-records/src/voice/index.ts';
import { useKeptOutage } from '../../data/kept-outage.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { RoadmapScoreLine, roadmapOf } from '../brand-voice/RoadmapResults.tsx';
import { ReferencesSection } from '../brand-voice/references/Screen.tsx';
import { AiPermission } from '../brand-voice/AiPermission.tsx';
import { OldAnswers } from './old-answers.tsx';
import {
  QuestionnaireBody,
  drawsNothing,
  questionnaireOrUnavailable,
  refusedReader,
  type CardForm,
  type CardQuestionnaire,
} from './questionnaire-parts.tsx';

type Questionnaire = QuestionnaireGetResult['questionnaire'];

const RELEASED_AS = { 'brand-voice': BRAND_VOICE_FORM, website: WEBSITE_ONBOARDING_FORM } as const;

/**
 * The release of `form` the client is on, as the answer names it. One this build does not hold
 * draws its answers by question code, in one section.
 */
export function definitionOf(form: CardForm, questionnaire: CardQuestionnaire): VoiceDefinition {
  const release = questionnaireRelease(RELEASED_AS[form], questionnaire.version);
  if (release !== undefined) return release.definition;
  const questionCodes = Object.keys(questionnaire.answers);
  return {
    version: questionnaire.version,
    questions: [],
    sections: [{ title: 'Answers', questionCodes }],
  };
}

function BrandVoiceBody(props: { readonly questionnaire: Questionnaire }): ReactElement {
  const { questionnaire } = props;
  const roadmap = roadmapOf(questionnaire);
  // An answer from before the copy carries none.
  const old = questionnaire.unmapped ?? [];
  return (
    <QuestionnaireBody
      form="brand-voice"
      questionnaire={questionnaire}
      definition={definitionOf('brand-voice', questionnaire)}
      none="No brand voice answers yet."
      beside={old.length === 0 ? null : <OldAnswers answers={old} />}
    >
      {roadmap === null ? null : <RoadmapScoreLine score={roadmap} />}
    </QuestionnaireBody>
  );
}

interface BrandVoiceSectionProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}

function QuestionnaireSection(props: BrandVoiceSectionProps): ReactElement | null {
  const { client, clientId } = props;
  const { state, reload, refresh } = useRead<QuestionnaireGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      questionnaireOrUnavailable(
        await client.read<QuestionnaireGetResult>('questionnaire.get', {
          clientId,
          history: true,
        }),
      ),
    deps: [client, clientId],
  });
  const asks = !refusedReader(state);
  useLiveRefresh(client, props.grantKey, `questionnaire:${clientId}`, refresh, asks);
  const drawn = useKeptOutage(state);
  if (drawsNothing(drawn)) return null;
  return (
    <section className="clbook__voice" aria-label="Brand voice" data-brand-voice>
      <h3 className="card__title">Brand voice</h3>
      <RecordState state={drawn} subject="brand voice" onRetry={reload} keep>
        {({ questionnaire }) => <BrandVoiceBody questionnaire={questionnaire} />}
      </RecordState>
      <ReferencesSection {...props} />
    </section>
  );
}

export function BrandVoiceSection(props: BrandVoiceSectionProps): ReactElement {
  return (
    <>
      <AiPermission {...props} readOnly compact />
      <QuestionnaireSection {...props} />
    </>
  );
}
