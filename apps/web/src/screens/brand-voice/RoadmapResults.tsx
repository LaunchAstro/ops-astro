// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's Scaling Roadmap results, worked out from section five of their brand voice answers
// (`roadmap-score.ts`), in the voice app's words: the score out of 100 and its tier, what the
// score says, the stage to start with, each of the eight stages, and each category's advice.
// Until all 24 roadmap questions are answered the page shows no score, only how many are still
// needed and the way back to them.
//
// Nothing here writes. A teammate who opens the address sees the same page, labelled as a
// preview of what the client sees.

import type { ReactElement } from 'react';
import {
  Banner,
  Card,
  Chip,
  DoorCard,
  Kpi,
  Meter,
  SectionHead,
  Stat,
  StatRow,
} from '@launchastro/ui';
import type { QuestionnaireGetResult } from '../../../../../packages/core-wire/src/index.ts';
import { VOICE_V5 } from '../../../../../packages/core-records/src/voice/definition.ts';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import {
  ROADMAP_CONTENT,
  roadmapAdvice,
  roadmapScore,
  roadmapTier,
  weakestStage,
  type RoadmapScore,
} from '../../../../../packages/core-records/src/voice/roadmap-score.ts';
import { useHeldKeys } from '../../data/held-keys.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { pathTo } from '../../routes.ts';
import { RecordState } from '../../views/record-state.tsx';

type Questionnaire = QuestionnaireGetResult['questionnaire'];

export interface RoadmapResultsProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}

const questions = (count: number): string => (count === 1 ? 'question' : 'questions');

/** The score for the answers drawn, or null when they are on a version this page cannot score. */
export const roadmapOf = (questionnaire: Questionnaire): RoadmapScore | null =>
  questionnaire.version === VOICE_V5.version
    ? roadmapScore(VOICE_V5, questionnaire.answers as VoiceAnswers)
    : null;

/** A stage's or category's tone: strong at 80 and over, weak under 40, as the voice app marks it. */
const toneOf = (percent: number): 'ok' | 'warn' | undefined =>
  percent >= 80 ? 'ok' : percent < 40 ? 'warn' : undefined;

/** The score once all 24 are answered, or how many are left. */
const scoreWords = (score: RoadmapScore): string =>
  score.remaining === 0
    ? `Score ${String(score.overall)} / 100 · ${roadmapTier(score.overall).name}`
    : `${String(score.answered)} of ${String(score.total)} answered: ${String(score.remaining)} more to see the results`;

/** The score on the client's record, in words: the app refuses a teammate the results (#3972). */
export function RoadmapScoreLine(props: { readonly score: RoadmapScore }): ReactElement {
  const { score } = props;
  return (
    <p data-roadmap-line={score.remaining === 0 ? score.overall : 'not-yet'}>
      {`Scaling Roadmap results: ${scoreWords(score)}`}
    </p>
  );
}

/** The way to the results with the score's words, on the questionnaire's first page. */
export function RoadmapDoor(props: {
  readonly score: RoadmapScore;
  readonly clientId: string;
}): ReactElement {
  const { score } = props;
  return (
    <div data-roadmap-door={score.remaining === 0 ? score.overall : 'not-yet'}>
      <DoorCard
        look="row"
        href={pathTo('portal:brand-voice-roadmap', { client: props.clientId })}
        title="Scaling Roadmap results"
        sub={scoreWords(score)}
      />
    </div>
  );
}

function NotYet(props: { readonly score: RoadmapScore; readonly clientId: string }): ReactElement {
  const { score } = props;
  return (
    <Card title={ROADMAP_CONTENT.title}>
      <div className="stack" data-roadmap-needed={score.remaining}>
        <p>
          <strong>
            Answer {score.remaining} more {questions(score.remaining)} to see your results.
          </strong>{' '}
          Every question counts towards your score. "Not sure" is an answer too.
        </p>
        <Meter label="Scaling Roadmap answered" value={score.answered} max={score.total} />
        <p>
          {score.answered} of {score.total} answered
        </p>
        <DoorCard
          look="row"
          href={pathTo('portal:brand-voice', { client: props.clientId })}
          title="Answer the roadmap questions"
          sub="They are the Scaling Roadmap section of your brand voice questionnaire."
        />
      </div>
    </Card>
  );
}

function Summary(props: { readonly score: RoadmapScore }): ReactElement {
  const { score } = props;
  const tier = roadmapTier(score.overall);
  const summary = roadmapAdvice('overall', score.overall);
  return (
    <Card
      title={ROADMAP_CONTENT.title}
      actions={<Chip tone={toneOf(score.overall)}>{tier.name}</Chip>}
    >
      <div className="stack" data-roadmap-score={score.overall} data-roadmap-tier={tier.key}>
        <Kpi
          label="Your score"
          value={String(score.overall)}
          of="100"
          track={{ value: score.overall, max: 100 }}
        />
        {summary === undefined ? null : (
          <>
            <h3 className="card__title">{summary.heading}</h3>
            <p>{summary.body}</p>
          </>
        )}
        <p data-roadmap-weakest={weakestStage(score).key}>
          Start with <strong>{weakestStage(score).title}</strong>. It scored lowest of your eight
          stages.
        </p>
      </div>
    </Card>
  );
}

function Stages(props: { readonly score: RoadmapScore }): ReactElement {
  return (
    <div className="stack">
      <SectionHead index="01" title="Your growth loop, stage by stage." />
      <p>
        Each stage feeds the next, and referrals bring new people back to the start. Three questions
        each.
      </p>
      <StatRow columns={4}>
        {ROADMAP_CONTENT.stages.map((stage) => {
          const result = props.score.stages[stage.key] ?? { yes: 0, total: 0, percent: 0 };
          return (
            <div key={stage.key} data-roadmap-stage={stage.key}>
              <Stat
                label={`Stage ${String(stage.number)} · ${stage.title}`}
                value={result.yes}
                of={result.total}
                track
                term={stage.tagline}
              />
            </div>
          );
        })}
      </StatRow>
    </div>
  );
}

/** One stage under its category: how it scored, what it is for and why it matters. */
function StageNote(props: {
  readonly stageKey: string;
  readonly score: RoadmapScore;
}): ReactElement | null {
  const stage = ROADMAP_CONTENT.stages.find((each) => each.key === props.stageKey);
  const part = props.score.stages[props.stageKey];
  if (stage === undefined || part === undefined) return null;
  return (
    <article className="stack">
      <p className="card__sub">
        Stage {stage.number} · {stage.title} · {part.yes} of {part.total}
      </p>
      <p>
        <strong>{stage.headline}</strong>
      </p>
      <p>
        <strong>The outcome:</strong> {stage.outcome}
      </p>
      {stage.why.length === 0 ? null : (
        <details>
          <summary>Why it matters</summary>
          {stage.why.map((item) => (
            <p key={item.text}>
              {item.text} <span className="card__sub">Source: {item.source}</span>
            </p>
          ))}
        </details>
      )}
    </article>
  );
}

function Categories(props: { readonly score: RoadmapScore }): ReactElement {
  return (
    <div className="stack">
      <SectionHead index="02" title="What to work on, area by area." />
      {ROADMAP_CONTENT.categories.map((category) => {
        const result = props.score.categories[category.key] ?? { yes: 0, total: 0, percent: 0 };
        const advice = roadmapAdvice(category.key, result.percent);
        return (
          <Card
            key={category.key}
            title={advice?.heading ?? category.title}
            sub={`${category.title} · ${String(result.percent)} / 100 · ${roadmapTier(result.percent).name}`}
          >
            <div className="stack" data-roadmap-category={category.key}>
              <Meter
                label={`${category.title} score`}
                value={result.percent}
                max={100}
                tone={toneOf(result.percent)}
              />
              {advice === undefined ? null : <p>{advice.body}</p>}
              {category.stages.map((key) => (
                <StageNote key={key} stageKey={key} score={props.score} />
              ))}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function Results(props: {
  readonly questionnaire: Questionnaire;
  readonly clientId: string;
  /** True for a reader who does not answer (a teammate); null while the keys are being asked. */
  readonly preview: boolean | null;
}): ReactElement {
  const score = roadmapOf(props.questionnaire);
  const mode = props.preview === null ? undefined : props.preview ? 'preview' : 'client';
  return (
    <section className="page stack" data-screen="roadmap-results" data-roadmap-mode={mode}>
      {props.preview === true ? (
        <Banner tone="info" lead="Preview.">
          The client sees these results. Nothing here changes their answers.
        </Banner>
      ) : null}
      {score === null ? (
        <Banner tone="info" lead="No score here.">
          These answers are on another version of the questionnaire, so the roadmap is not scored
          here.
        </Banner>
      ) : score.remaining > 0 ? (
        <NotYet score={score} clientId={props.clientId} />
      ) : (
        <>
          <Summary score={score} />
          <Stages score={score} />
          <Categories score={score} />
        </>
      )}
    </section>
  );
}

export function RoadmapResultsScreen(props: RoadmapResultsProps): ReactElement {
  const { client, clientId } = props;
  const keys = useHeldKeys(client, true);
  const { state, reload, refresh } = useRead<QuestionnaireGetResult>({
    grantKey: props.grantKey,
    run: async () => await client.read<QuestionnaireGetResult>('questionnaire.get', { clientId }),
    deps: [clientId],
  });
  useLiveRefresh(client, props.grantKey, `questionnaire:${clientId}`, refresh);
  return (
    <RecordState state={state} subject="Scaling Roadmap results" onRetry={reload} keep>
      {(value) => (
        <Results
          questionnaire={value.questionnaire}
          clientId={clientId}
          preview={keys === null ? null : !keys.has('questionnaire:write')}
        />
      )}
    </RecordState>
  );
}
