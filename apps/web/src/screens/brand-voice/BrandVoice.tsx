// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice questionnaire, drawn from `questionnaire.get`: the welcome and its
// sections, then one section's questions at a time. The show rules run here as the client
// types, through the same rules module the server checks with, so a follow-up appears the
// moment its answer does. Answers save on their own (`use-voice-saves.ts`); every waiting save
// is sent before a section changes. A submit goes out only once every answer on the page is saved.
// Where a colleague's different answer meets one still waiting, both are shown and the person
// chooses, with the website form's own card (#3986).
//
// Only the client person holds `questionnaire:write`, so only they answer. Anyone else who may
// open the address, a teammate, sees the same questionnaire as a preview: labelled, every
// answer box held, and nothing sent.

import { useState, type ReactElement } from 'react';
import { Banner, Button, SectionHead, sectionIndex } from '@launchastro/ui';
import type { QuestionnaireGetResult } from '../../../../../packages/core-wire/src/index.ts';
import { VOICE_V5 } from '../../../../../packages/core-records/src/voice/definition.ts';
import {
  questionShows,
  voiceProgress,
  voiceReadiness,
  voiceQuestion,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import { useHeldKeys } from '../../data/held-keys.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { changedWords } from '../website-onboarding/newer-answers.ts';
import { sectionMinutes, sectionTitle } from './labels.ts';
import { useOpenAtTop } from './open-at-top.ts';
import { Overview } from './overview.tsx';
import { FilesStillChecked } from './references/checking.tsx';
import { ReferencesDoor } from './references/Screen.tsx';
import { AiPermission } from './AiPermission.tsx';
import { RoadmapDoor, roadmapOf } from './RoadmapResults.tsx';
import { QuestionToAnswer } from './question-to-answer.tsx';
import { useSubmit, useSubmitHold } from './use-submit.ts';
import type { Held as SubmitHold } from '../task/held-operations.ts';
import { moment, useVoiceSaves, type VoiceSaves } from './use-voice-saves.ts';

type Questionnaire = QuestionnaireGetResult['questionnaire'];

export interface BrandVoiceProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly storage: Storage | null;
}

const shownIn = (answers: VoiceAnswers, index: number) =>
  (VOICE_V5.sections[index]?.questionCodes ?? [])
    .filter((code) => questionShows(VOICE_V5, answers, code))
    .flatMap((code) => voiceQuestion(VOICE_V5, code) ?? []);

interface Held {
  readonly lead: string;
  readonly words: string;
}

/** Held while the keys are still being asked: nothing is sent, nothing said, no mode claimed. */
const WAITING: Held = { lead: '', words: '' };

/** The mode the page names: answering, the preview, or none while it is not yet known. */
const modeOf = (held: Held | null): 'answer' | 'preview' | undefined => {
  if (held === null) return 'answer';
  return held === WAITING ? undefined : 'preview';
};

/**
 * Why the answers read and do not change here, or null when the client answers them. While the
 * keys are still being asked (`writes` null) nothing is sent and nothing is said yet.
 */
function heldBecause(questionnaire: Questionnaire, writes: boolean | null): Held | null {
  if (questionnaire.archived) {
    return {
      lead: 'Read only.',
      words: 'This client is archived: its answers read and do not change.',
    };
  }
  if (questionnaire.version !== VOICE_V5.version) {
    return {
      lead: 'Read only.',
      words: 'These answers are on another version of the questionnaire, so they read only here.',
    };
  }
  if (writes === null) return WAITING;
  return writes ? null : { lead: 'Preview.', words: 'The client answers this.' };
}

interface SectionPageProps {
  readonly index: number;
  readonly answers: VoiceAnswers;
  readonly held: boolean;
  readonly saves: VoiceSaves;
  readonly go: (index: number | null) => void;
}

function SectionPage(props: SectionPageProps): ReactElement {
  const { index, saves } = props;
  const title = sectionTitle(VOICE_V5.sections[index]?.title ?? '');
  // A question with a choice still to make stays, though its own show rule no longer holds.
  const drawn = (VOICE_V5.sections[index]?.questionCodes ?? [])
    .filter((code) => saves.choices.has(code) || questionShows(VOICE_V5, props.answers, code))
    .flatMap((code) => voiceQuestion(VOICE_V5, code) ?? []);
  return (
    <div className="stack" data-voice-open-section={VOICE_V5.sections[index]?.title}>
      <SectionHead index={sectionIndex(index + 1)} title={title} />
      <div className="stack">
        {drawn.map((question) => (
          <QuestionToAnswer
            key={question.code}
            definition={VOICE_V5}
            question={question}
            answers={props.answers}
            disabled={props.held}
            saves={saves}
          />
        ))}
      </div>
      <div className="form__actions">
        <span data-voice-back>
          <Button onClick={() => void props.go(null)}>All sections</Button>
        </span>
        {index + 1 < VOICE_V5.sections.length ? (
          <span data-voice-next>
            <Button variant="primary" onClick={() => void props.go(index + 1)}>
              Next section
            </Button>
          </span>
        ) : null}
      </div>
    </div>
  );
}

const linesOf = (answers: VoiceAnswers, choices: VoiceSaves['choices']) =>
  voiceProgress(VOICE_V5, answers).sections.map((line, index) => ({
    title: line.section,
    answered: line.answered,
    total: line.total,
    minutes: sectionMinutes(shownIn(answers, index)),
    changed: changedWords(
      (VOICE_V5.sections[index]?.questionCodes ?? []).filter((code) => choices.has(code)).length,
    ),
  }));

/**
 * The answers as drawn: what was read, under what this page saved since that read was asked for,
 * under the drafts this tab holds. A later read shows a colleague's later answer; typing stays.
 */
function drawnAnswers({ answers }: Questionnaire, asked: number, saves: VoiceSaves): VoiceAnswers {
  const since = [...saves.landed].filter(([, { at }]) => at > asked);
  return {
    ...answers,
    ...Object.fromEntries(since.map(([code, { answer }]) => [code, answer])),
    ...saves.drafts,
  };
}

/** The door to the Scaling Roadmap results, scored on the answers as drawn. */
function RoadmapEntry(props: {
  readonly questionnaire: Questionnaire;
  readonly answers: VoiceAnswers;
}): ReactElement | null {
  const score = roadmapOf({ ...props.questionnaire, answers: props.answers });
  return score === null ? null : (
    <RoadmapDoor score={score} clientId={props.questionnaire.clientId} />
  );
}

const HeldBanner = (props: { readonly held: Held | null }): ReactElement | null =>
  props.held === null || props.held === WAITING ? null : (
    <Banner tone="info" lead={props.held.lead}>
      {props.held.words}
    </Banner>
  );

interface AnsweringProps extends BrandVoiceProps {
  readonly questionnaire: Questionnaire;
  /** When this read was asked for, on the tab's own count. */
  readonly asked: number;
  readonly writes: boolean | null;
  readonly reload: () => void;
  readonly submitHold: SubmitHold;
}

/** The saves of this read's answers; answers on another version are not compared with. */
function useSavesOf(props: AnsweringProps, enabled: boolean): VoiceSaves {
  const { client, clientId, storage, asked } = props;
  const { version, answers } = props.questionnaire;
  return useVoiceSaves({
    client,
    clientId,
    version,
    storage,
    enabled,
    read: version === VOICE_V5.version ? { answers, asked } : null,
    definition: VOICE_V5,
  });
}

function Answering(props: AnsweringProps): ReactElement {
  const { questionnaire, client, clientId } = props;
  const held = heldBecause(questionnaire, props.writes);
  const saves = useSavesOf(props, held === null);
  const answers = drawnAnswers(questionnaire, props.asked, saves);
  const [open, setOpen] = useState<number | null>(null);
  const page = useOpenAtTop(open);
  const sending = useSubmit(props, answers, saves.saveAll, saves.undecided);
  const go = (index: number | null): void => {
    void saves.flush().then(() => setOpen(index));
  };
  return (
    <section className="page" data-screen="brand-voice" data-voice-mode={modeOf(held)} ref={page}>
      <HeldBanner held={held} />
      {open === null ? <ReferencesDoor clientId={clientId} /> : null}
      {open === null ? (
        <AiPermission client={client} clientId={clientId} grantKey={props.grantKey} />
      ) : null}
      {open === null ? <RoadmapEntry questionnaire={questionnaire} answers={answers} /> : null}
      {open === null ? (
        <Overview
          sections={linesOf(answers, saves.choices)}
          readiness={voiceReadiness(VOICE_V5, answers)}
          submittedAt={questionnaire.submissions[0]?.submittedAt ?? null}
          writes={held === null}
          submitting={sending.busy}
          submitFailure={sending.failure}
          files={
            held === null ? (
              <FilesStillChecked client={client} clientId={clientId} grantKey={props.grantKey} />
            ) : null
          }
          onOpen={go}
          onSubmit={sending.submit}
        />
      ) : (
        <SectionPage index={open} answers={answers} held={held !== null} saves={saves} go={go} />
      )}
    </section>
  );
}

export function BrandVoiceScreen(props: BrandVoiceProps): ReactElement {
  const { client, clientId } = props;
  const keys = useHeldKeys(client, true);
  const submitHold = useSubmitHold(`${props.grantKey}:${clientId}`);
  const { state, reload, refresh } = useRead<QuestionnaireGetResult & { readonly asked: number }>({
    grantKey: props.grantKey,
    run: async () => {
      const asked = moment();
      const read = await client.read<QuestionnaireGetResult>('questionnaire.get', { clientId });
      return 'ok' in read ? { ...read, value: { ...read.value, asked } } : read;
    },
    deps: [clientId],
  });
  useLiveRefresh(client, props.grantKey, `questionnaire:${clientId}`, refresh);
  return (
    <RecordState state={state} subject="brand voice questionnaire" onRetry={reload} keep>
      {(value) => (
        <Answering
          {...props}
          questionnaire={value.questionnaire}
          asked={value.asked}
          writes={keys === null ? null : keys.has('questionnaire:write')}
          reload={reload}
          submitHold={submitHold}
        />
      )}
    </RecordState>
  );
}
