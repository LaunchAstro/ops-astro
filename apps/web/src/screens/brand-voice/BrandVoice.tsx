// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice questionnaire, drawn from `questionnaire.get`: the welcome and its
// sections, then one section's questions at a time. The show rules run here as the client
// types, through the same rules module the server checks with, so a follow-up appears the
// moment its answer does. Answers save on their own (`use-voice-saves.ts`); every waiting save
// is sent before a section changes and before a submit.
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
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import { useHeldKeys } from '../../data/held-keys.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import { RecordState } from '../../views/record-state.tsx';
import { sectionMinutes, sectionTitle } from './labels.ts';
import { Overview } from './overview.tsx';
import { ReferencesDoor } from './references/Screen.tsx';
import { AiPermission } from './AiPermission.tsx';
import { RoadmapDoor, roadmapOf } from './RoadmapResults.tsx';
import { QuestionCard } from './question-card.tsx';
import { useVoiceSaves, type VoiceSaves } from './use-voice-saves.ts';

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

interface Submitting {
  readonly busy: boolean;
  readonly failure: string | null;
  readonly submit: () => void;
}

/** Sends every waiting save, then submits; a submit that lands reads the questionnaire again. */
function useSubmit(
  client: OperationsClient,
  clientId: string,
  flush: () => Promise<void>,
  reload: () => void,
): Submitting {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    await flush();
    const result = await client.mutate('questionnaire.submit', { clientId });
    const failed = describeFailure(result);
    setBusy(false);
    setFailure(failed);
    if (failed === null) reload();
  };
  return { busy, failure, submit: () => void run() };
}

interface SectionPageProps {
  readonly index: number;
  readonly answers: VoiceAnswers;
  readonly held: boolean;
  readonly saves: VoiceSaves;
  readonly onAnswer: (code: string, answer: VoiceAnswer) => void;
  readonly go: (index: number | null) => void;
}

function SectionPage(props: SectionPageProps): ReactElement {
  const { index, saves } = props;
  const title = sectionTitle(VOICE_V5.sections[index]?.title ?? '');
  return (
    <div className="stack" data-voice-open-section={VOICE_V5.sections[index]?.title}>
      <SectionHead index={sectionIndex(index + 1)} title={title} />
      <div className="stack">
        {shownIn(props.answers, index).map((question) => (
          <QuestionCard
            key={question.code}
            definition={VOICE_V5}
            question={question}
            answers={props.answers}
            disabled={props.held}
            failure={saves.failed.get(question.code)}
            onChange={(answer) => {
              props.onAnswer(question.code, answer);
            }}
            onRetry={() => {
              saves.retry(question.code);
            }}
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

const linesOf = (answers: VoiceAnswers) =>
  voiceProgress(VOICE_V5, answers).sections.map((line, index) => ({
    title: line.section,
    answered: line.answered,
    total: line.total,
    minutes: sectionMinutes(shownIn(answers, index)),
  }));

/** The answers as drawn: what was read, under the drafts this tab holds, under this page's edits. */
function useAnswers(
  questionnaire: Questionnaire,
  saves: VoiceSaves,
): { readonly answers: VoiceAnswers; readonly answer: (code: string, to: VoiceAnswer) => void } {
  const [edits, setEdits] = useState<VoiceAnswers>({});
  return {
    answers: { ...questionnaire.answers, ...saves.drafts, ...edits },
    answer: (code, to) => {
      setEdits((now) => ({ ...now, [code]: to }));
      saves.edit(code, to);
    },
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

function Answering(
  props: BrandVoiceProps & {
    readonly questionnaire: Questionnaire;
    readonly writes: boolean | null;
    readonly reload: () => void;
  },
): ReactElement {
  const { questionnaire, client, clientId, storage } = props;
  const held = heldBecause(questionnaire, props.writes);
  const { version } = questionnaire;
  const saves = useVoiceSaves({ client, clientId, version, storage, enabled: held === null });
  const { answers, answer } = useAnswers(questionnaire, saves);
  const [open, setOpen] = useState<number | null>(null);
  const sending = useSubmit(client, clientId, saves.flush, props.reload);
  const go = (index: number | null): void => {
    void saves.flush().then(() => setOpen(index));
  };
  return (
    <section className="page" data-screen="brand-voice" data-voice-mode={modeOf(held)}>
      <HeldBanner held={held} />
      {open === null ? <ReferencesDoor clientId={clientId} /> : null}
      {open === null ? (
        <AiPermission client={client} clientId={clientId} grantKey={props.grantKey} />
      ) : null}
      {open === null ? <RoadmapEntry questionnaire={questionnaire} answers={answers} /> : null}
      {open === null ? (
        <Overview
          sections={linesOf(answers)}
          readiness={voiceReadiness(VOICE_V5, answers)}
          submittedAt={questionnaire.submissions[0]?.submittedAt ?? null}
          writes={held === null}
          submitting={sending.busy}
          submitFailure={sending.failure}
          onOpen={go}
          onSubmit={sending.submit}
        />
      ) : (
        <SectionPage
          index={open}
          answers={answers}
          held={held !== null}
          saves={saves}
          go={go}
          onAnswer={answer}
        />
      )}
    </section>
  );
}

export function BrandVoiceScreen(props: BrandVoiceProps): ReactElement {
  const { client, clientId } = props;
  const keys = useHeldKeys(client, true);
  const { state, reload, refresh } = useRead<QuestionnaireGetResult>({
    grantKey: props.grantKey,
    run: async () => await client.read<QuestionnaireGetResult>('questionnaire.get', { clientId }),
    deps: [clientId],
  });
  useLiveRefresh(client, props.grantKey, `questionnaire:${clientId}`, refresh);
  return (
    <RecordState state={state} subject="brand voice questionnaire" onRetry={reload} keep>
      {(value) => (
        <Answering
          {...props}
          questionnaire={value.questionnaire}
          writes={keys === null ? null : keys.has('questionnaire:write')}
          reload={reload}
        />
      )}
    </RecordState>
  );
}
