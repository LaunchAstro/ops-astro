// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.get` for the `website_onboarding` form: one client's website onboarding
// questionnaire as it stands, read from the release the answers were given on through the website
// rules (what shows, a fallback only while its link is unmet, progress of the shown questions and
// readiness of the shown required ones), the client's website submissions, each with its snapshot
// only when `snapshots` is sent, each answer's earlier values with `history` (a client's own
// login sees only its own name there), and the prefill offers from that client's own brand voice
// and earlier website answers. Who may read which client is asked by `questionnaire-read.ts`
// first, at that client's party scope; here a client of another business and an id naming nothing
// are NOT_FOUND alike. Reading writes nothing.

import {
  WEBSITE_ONBOARDING_FORM,
  fieldHistoryOf,
  followupShows,
  listWebsiteSubmissions,
  questionnaireRelease,
  readWebsiteAnswers,
  readWebsiteOffers,
  websiteProgress,
  websiteQuestionShows,
  websiteReadiness,
  type TenantQuery,
  type WebsiteAnswersRead,
  type WebsiteDefinition,
} from '../../../core-records/src/index.ts';
import type {
  RecordFieldChangeView,
  WebsiteQuestionnaireGetResult,
} from '../../../core-wire/src/index.ts';
import { refuseNotFound } from '../commands/refusal.ts';

type AnswerHistory = Readonly<Record<string, readonly RecordFieldChangeView[]>>;

/** The release the answers were given on; one this build does not hold has no questions here. */
function definitionOf(held: WebsiteAnswersRead): WebsiteDefinition {
  const release = questionnaireRelease(WEBSITE_ONBOARDING_FORM, held.version);
  return (
    (release?.definition as WebsiteDefinition | undefined) ?? {
      version: held.version,
      voiceVersion: '',
      questions: [],
      sections: [],
      prefill: [],
    }
  );
}

async function answerHistory(
  tx: TenantQuery,
  held: WebsiteAnswersRead,
  codes: readonly string[],
  namedOnly: string | undefined,
): Promise<AnswerHistory> {
  const answered = codes.filter((code) => Object.hasOwn(held.answers, code));
  if (held.recordId === null || held.revision === null || answered.length === 0) return {};
  const changes = await fieldHistoryOf(tx, held.recordId, answered, held.revision, namedOnly);
  return Object.fromEntries(answered.map((code) => [code, changes.get(code) ?? []]));
}

/** The client's website questionnaire, or NOT_FOUND for no client of this business. */
export async function readWebsiteQuestionnaire(
  tx: TenantQuery,
  clientId: string,
  snapshots = false,
  history = false,
  namedOnly?: string,
): Promise<WebsiteQuestionnaireGetResult | ReturnType<typeof refuseNotFound>> {
  // At read committed, listed submissions must precede the answers read beside them.
  const submissions = await listWebsiteSubmissions(tx, clientId, snapshots);
  const held = await readWebsiteAnswers(tx, clientId);
  if (held === undefined) return refuseNotFound(['clientId']);
  const definition = definitionOf(held);
  const { answers } = held;
  const codes = definition.questions.map((question) => question.code);
  const progress = websiteProgress(definition, answers);
  const readiness = websiteReadiness(definition, answers);
  return {
    ok: true,
    questionnaire: {
      clientId,
      form: 'website_onboarding',
      version: held.version,
      archived: held.archived,
      recordId: held.recordId,
      answers,
      shows: codes.filter((code) => websiteQuestionShows(definition, answers, code)),
      followups: codes.filter((code) => followupShows(definition, answers, code)),
      progress: {
        ...progress,
        required: readiness.required,
        remaining: readiness.remaining,
        ready: readiness.ready,
        missingLinks: readiness.missingLinks,
      },
      submissions,
      ...(history ? { history: await answerHistory(tx, held, codes, namedOnly) } : {}),
      offers: await readWebsiteOffers(tx, held),
    },
  };
}
