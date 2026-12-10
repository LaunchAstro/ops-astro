// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.get` (#2715, spec #2712): one client's brand voice questionnaire as it stands,
// spread into `READ_CATALOGUE` through `client-reads.ts`. The definition version, the answers
// held, what shows and the progress, all from the one rules module the screens use, and the
// client's submissions (#2716), each with its answer snapshot only when `snapshots` is sent,
// and with `history` each held answer's earlier values from the engine's field change history,
// newest first, by whom and when: what the client record's Brand voice section draws. A reader
// outside the team (a client's login) sees a name only on its own changes. Neither is
// read on the agent path, which calls `readQuestionnaire` with both off. The answers given on
// earlier releases before an upgrade come back too, read only, all of that client's, and the
// consent receipts copied from the voice app, as history only.
//
// `questionnaire:read` is asked at that client's party scope inside `serve`, never at the
// door: the door asks a business read at business scope, and a client person holds the key at
// their own client only. A business-wide grant reaches every client, a grant at one client
// that client alone. A caller holding the key at no client is SCOPE_NOT_GRANTED whatever id it
// sends; one holding it elsewhere is answered NOT_FOUND for a client its grants do not reach,
// a client of another business and an id naming nothing alike, so a refusal never tells
// another client's existence. An agent reads it on the agent path only, inside a
// delegation minted for that client's record (`agent-operations.ts`). With `form` sent as
// `website_onboarding` it reads the client's website onboarding questionnaire instead, under the
// same key at the same scope (`questionnaire-website-read.ts`).

import {
  checkAuthority,
  fieldHistoryOf,
  followupShows,
  heldScopes,
  isUuid,
  listVoiceConsents,
  listVoiceSubmissions,
  questionShows,
  readVoiceAnswers,
  subjectsOf,
  voiceProgress,
  voiceReadiness,
  BRAND_VOICE_FORM,
  currentQuestionnaireRelease,
  questionnaireRelease,
  type TenantQuery,
  type VoiceAnswersRead,
  type VoiceConsentRead,
  type VoiceDefinition,
  type VoiceSubmissionRead,
} from '../../../core-records/src/index.ts';
import type {
  QuestionnaireGetResult,
  RecordFieldChangeView,
} from '../../../core-wire/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';
import { readWebsiteQuestionnaire } from './questionnaire-website-read.ts';

export interface QuestionnaireReadOperands {
  readonly 'questionnaire.get': {
    readonly clientId: string;
    readonly website: boolean;
    readonly snapshots: boolean;
    readonly history: boolean;
  };
}

export type { QuestionnaireGetResult };

const CLIENT_FIX = 'Send clientId as a client’s id from client.list.';
const SNAPSHOTS_FIX = 'Send snapshots as true for each submission’s answers, or leave it out.';
const HISTORY_FIX = 'Send history as true for each answer’s earlier values, or leave it out.';
const FORM_FIX = 'Send form as brand_voice or website_onboarding, or leave it out for brand_voice.';

/** A caller holding `questionnaire:read` at no client and not business-wide: no id is looked at. */
const NO_KEY_ANYWHERE = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

type AnswerHistory = Readonly<Record<string, readonly RecordFieldChangeView[]>>;

/**
 * The release the answers were given on, or the current one before the first answer. A release
 * this build does not hold has no questions here, so no progress or readiness is claimed for it.
 */
function definitionOf(held: VoiceAnswersRead): VoiceDefinition {
  if (held.recordId === null) return currentQuestionnaireRelease(BRAND_VOICE_FORM).definition;
  const release = questionnaireRelease(BRAND_VOICE_FORM, held.version);
  return release?.definition ?? { version: held.version, questions: [], sections: [] };
}

/** The answer `questionnaire.get` gives for answers held: the rules module's view of them. */
export function questionnaireView(
  held: VoiceAnswersRead,
  submissions: readonly VoiceSubmissionRead[] = [],
  history?: AnswerHistory,
  consentHistory: readonly VoiceConsentRead[] = [],
): QuestionnaireGetResult {
  const definition = definitionOf(held);
  const { answers } = held;
  const codes = definition.questions.map((question) => question.code);
  const progress = voiceProgress(definition, answers);
  const readiness = voiceReadiness(definition, answers);
  return {
    ok: true,
    questionnaire: {
      clientId: held.clientId,
      version: held.version,
      archived: held.archived,
      recordId: held.recordId,
      answers,
      shows: codes.filter((code) => questionShows(definition, answers, code)),
      followups: codes.filter((code) => followupShows(definition, answers, code)),
      progress: {
        ...progress,
        required: readiness.required,
        remaining: readiness.remaining,
        ready: readiness.ready,
      },
      submissions,
      ...(history === undefined ? {} : { history }),
      earlier: held.earlier,
      unmapped: held.unmapped,
      consentHistory,
    },
  };
}

/**
 * Each held answer's earlier values, keyed by question code in the definition's order, from the
 * changes up to the revision the answers were read at, so no change newer than the answers shows.
 */
async function answerHistory(
  tx: TenantQuery,
  held: VoiceAnswersRead,
  namedOnly: string | undefined,
): Promise<AnswerHistory> {
  const codes = definitionOf(held)
    .questions.map((question) => question.code)
    .filter((code) => Object.hasOwn(held.answers, code));
  if (held.recordId === null || held.revision === null || codes.length === 0) return {};
  const changes = await fieldHistoryOf(tx, held.recordId, codes, held.revision, namedOnly);
  return Object.fromEntries(codes.map((code) => [code, changes.get(code) ?? []]));
}

/** The client's questionnaire for a caller holding `questionnaire:read` there, else NOT_FOUND. */
export async function readQuestionnaire(
  tx: TenantQuery,
  reached: boolean,
  clientId: string,
  snapshots = false,
  history = false,
  namedOnly?: string,
): Promise<QuestionnaireGetResult | ReturnType<typeof refuseNotFound>> {
  if (!reached) return refuseNotFound(['clientId']);
  // A listed submission must precede the answers, so it cannot lead their progress.
  const submissions = await listVoiceSubmissions(tx, clientId, snapshots);
  const held = await readVoiceAnswers(tx, clientId);
  if (held === undefined) return refuseNotFound(['clientId']);
  return questionnaireView(
    held,
    submissions,
    history ? await answerHistory(tx, held, namedOnly) : undefined,
    await listVoiceConsents(tx, clientId),
  );
}

export const QUESTIONNAIRE_READS: {
  readonly 'questionnaire.get': ReadRow<'questionnaire.get'>;
} = {
  'questionnaire.get': {
    identifiers: ['clientId'],
    parse: ({ clientId, form, snapshots, history }) => {
      if (!isUuid(clientId)) return { ok: false, refusal: invalid('clientId', CLIENT_FIX) };
      if (form !== undefined && form !== 'brand_voice' && form !== 'website_onboarding')
        return { ok: false, refusal: invalid('form', FORM_FIX) };
      if (snapshots !== undefined && typeof snapshots !== 'boolean')
        return { ok: false, refusal: invalid('snapshots', SNAPSHOTS_FIX) };
      if (history !== undefined && typeof history !== 'boolean')
        return { ok: false, refusal: invalid('history', HISTORY_FIX) };
      return {
        ok: true,
        operands: {
          clientId: clientId.toLowerCase(),
          website: form === 'website_onboarding',
          snapshots: snapshots === true,
          history: history === true,
        },
      };
    },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    disclosed: (answer) => ('questionnaire' in answer ? answer.questionnaire.clientId : undefined),
    async serve(tx, session, { clientId, website, snapshots, history }) {
      const subjects = subjectsOf(session);
      const key = { collection: 'questionnaire', action: 'read' } as const;
      const asked = await checkAuthority(tx, subjects, {
        ...key,
        scope: { kind: 'party', id: clientId },
      });
      // A client's own login reads no teammate's name in its answers' history, only its own.
      const namedOnly = session.roleKey === null ? session.actorId : undefined;
      if (asked.ok && website)
        return await readWebsiteQuestionnaire(tx, clientId, snapshots, history, namedOnly);
      if (asked.ok)
        return await readQuestionnaire(tx, true, clientId, snapshots, history, namedOnly);
      // Held somewhere else: this client is not theirs, answered as an id naming nothing.
      return (await heldScopes(tx, subjects, key)).length === 0
        ? NO_KEY_ANYWHERE
        : refuseNotFound(['clientId']);
    },
  },
};
