// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice questionnaire's commands (#2715, spec #2712), joined into
// `ClientCommandName` and spread into `RECORD_SURFACE`: a client's answers on
// the client's record. Each is asked at the client's party scope, so a grant
// held at one client reaches that client alone, except `import`, which is asked
// business-wide.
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
// - `questionnaire.upgrade` moves the client's answers to a later questionnaire
//   release: each answer whose question is unchanged is carried, option codes
//   translated through the release's mapping, and a changed question starts
//   unanswered; the earlier release's answers stay on the record, read only.
//   Under `questionnaire:manage` at the client, a person's only: never an
//   agent's and never a client login's. Audited.
// - `questionnaire.import` copies one space of the voice app's export onto its
//   client: a dry run unless `apply` is true. Under `questionnaire:manage`
//   business-wide, the owner's and administrators', never an agent's. A client
//   that already has answers, of another business or archived is refused.
// - `questionnaire.handoff` reads a client's submitted answers and reference files
//   for the work that follows, and names each file it leaves out, with why.
//   Under `questionnaire:manage` at the client, a staff member's only.
// - `voice_pack.publish` puts the voice pack prepared from those answers on the
//   client, one row a round, never changed after. Under `questionnaire:manage`
//   at the client, a person's only: never an agent's and never a client
//   login's. Audited.
// - `voice_pack.get` reads where that pack stands and the latest one published,
//   under `questionnaire:read` at the client: the client person on their own
//   client and teammates where granted. Never an agent's.
// - `voice_review.verdict` and `voice_review.feedback` save the client's own
//   review of that pack, under `questionnaire:write` at the client: its own
//   login's alone, never a teammate's and never an agent's. Audited.
// - `voice_review.request_refinement` asks for a refined round and
//   `voice_review.finish` finishes the review, the client's own login's alone
//   the same way; `voice_pack.mark_ready` is the team's finish, under
//   `questionnaire:manage` at the client. Audited.
// - `voice_pack.feedback` reads every round with the client's review of it,
//   under `questionnaire:manage` at the client, a staff member's only.
// - `voice_pack.publish_page` publishes the pack's page, edited in Docs, as the
//   client's next round, and `voice_pack.page` reads what that would change.
//   Both under `questionnaire:manage` at the client the page itself names, a
//   person's only.
// - `voice_pack.portrait` writes a finished pack's portrait, under
//   `questionnaire:manage` at the client. Audited.

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare, read } from './surface-builders.ts';

export const QUESTIONNAIRE_COLLECTION = 'questionnaire';

export const QUESTIONNAIRE_SURFACE: readonly CommandDeclaration[] = [
  declare('questionnaire.answer', 'write', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientId'],
    audited: false,
  }),
  read('questionnaire.handoff', QUESTIONNAIRE_COLLECTION, { action: 'manage' }),
  read('questionnaire.get', QUESTIONNAIRE_COLLECTION, {
    agent: 'delegated',
    authorisedOn: 'target',
  }),
  declare('questionnaire.submit', 'write', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientId'],
  }),
  declare('questionnaire.upgrade', 'manage', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientId'],
  }),
  read('voice_pack.get', QUESTIONNAIRE_COLLECTION, { authorisedOn: 'target' }),
  declare('voice_pack.publish', 'manage', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['clientId'],
  }),
  ...(
    [
      ['voice_review.verdict', 'write'],
      ['voice_review.feedback', 'write'],
      ['voice_review.request_refinement', 'write'],
      ['voice_review.finish', 'write'],
      ['voice_pack.mark_ready', 'manage'],
      ['voice_pack.portrait', 'manage'],
    ] as const
  ).map(([name, action]) =>
    declare(name, action, {
      collection: QUESTIONNAIRE_COLLECTION,
      targetsExistingRecord: false,
      authorisedOn: 'target',
      untargetedIdentifiers: ['clientId'],
    }),
  ),
  read('voice_pack.feedback', QUESTIONNAIRE_COLLECTION, { action: 'manage' }),
  read('voice_pack.page', QUESTIONNAIRE_COLLECTION, { action: 'manage' }),
  declare('voice_pack.publish_page', 'manage', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    authorisedOn: 'target',
    untargetedIdentifiers: ['pageId'],
  }),
  declare('questionnaire.import', 'manage', {
    collection: QUESTIONNAIRE_COLLECTION,
    targetsExistingRecord: false,
    untargetedIdentifiers: ['clientId'],
  }),
];
