// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice questionnaire's commands (#2715, spec #2712), joined into
// `ClientCommandName` and spread into `RECORD_SURFACE`: a client's answers on
// the client's record. Both are asked at the client's party scope, so a grant
// held at one client reaches that client alone.
//
// - `questionnaire.answer` saves one answer, the tracked action `questionnaire
//   answer saved (question)`. `questionnaire:write` is a client person's, on
//   their own client, issued by a client login's acceptance (#2723) and never
//   through Settings ▸ Access; never an agent's. Not audited, as autosave is
//   (CS-2.20): each answer's old and new value, by whom and when, is the
//   engine's field change history.
// - `questionnaire.get` reads the definition version, the answers, what shows
//   and the progress under `questionnaire:read`: the owner, administrators and
//   teammates where granted, the client person on their own client, and an
//   agent inside a delegation minted for that client's record.
// - `questionnaire.submit` submits the answers once 80 percent are given: one
//   append-only submission holding a snapshot of the answers, the tracked
//   action `form submitted (brand voice, version)`, audited (CS-11.25). Under
//   the same `questionnaire:write` at the client as an answer, never an
//   agent's. Submitting again adds a submission; nothing is locked.

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare, read } from './surface-builders.ts';

export type QuestionnaireCommandName =
  'questionnaire.answer' | 'questionnaire.get' | 'questionnaire.submit';

export const QUESTIONNAIRE_COLLECTION = 'questionnaire';

export const QUESTIONNAIRE_SURFACE: readonly CommandDeclaration[] = [
  declare('questionnaire.answer', 'write', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientId'],
    audited: false,
  }),
  read('questionnaire.get', QUESTIONNAIRE_COLLECTION, { agent: 'delegated' }),
  declare('questionnaire.submit', 'write', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientId'],
  }),
];
