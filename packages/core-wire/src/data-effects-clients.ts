// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's own writes' data effects (C60, #2316, #2209), spread into
// `COMMAND_EFFECTS` in `data-effects.ts`, which is at its line cap.

import type { ClientCommandName } from './surface-client-names.ts';
import { business, client, writing, type DataEffects } from './data-effects-types.ts';
import { READ } from './data-effects-shapes.ts';

export const CLIENT_EFFECTS: { readonly [Name in ClientCommandName]: DataEffects } = {
  'client.import': writing([
    ...client(
      'clients',
      'records',
      'people',
      'person_identifiers',
      'record_links',
      'record_field_changes',
    ),
    ...business('record_types', 'field_defs'),
  ]),
  // #4004: a finish makes the file's scan row by a trigger, and a removal takes it with the file.
  'reference.import': {
    ...writing(client('client_references', 'client_reference_copies', 'file_scans')),
    intake: ['upload'],
    outside: [{ provider: 'media-store', forClient: true }],
  },
  'reference.upload_start': {
    ...writing(client('client_references')),
    intake: ['upload'],
    outside: [{ provider: 'media-store', forClient: true }],
  },
  'reference.upload_parts': {
    ...writing([]),
    intake: ['upload'],
    outside: [{ provider: 'media-store', forClient: true }],
  },
  'reference.upload_complete': {
    ...writing(client('client_references', 'file_scans')),
    intake: ['upload'],
    outside: [{ provider: 'media-store', forClient: true }],
  },
  'reference.list': READ,
  // Where it finds the store changed it marks the scan once and rings, for the operator (#4004): no
  // record of the client's, and nothing the first-client gate holds.
  'reference.sign_read': READ,
  'reference.remove': {
    ...writing(client('client_references', 'client_reference_copies', 'file_scans')),
    outside: [{ provider: 'media-store', forClient: true }],
  },
  'reference.annotate': writing(client('client_references')),
  'client.set_privacy': writing(client('clients')),
  'client.set_ai_permission': writing(client('clients', 'client_model_requests')),
  'client.ai_permission': READ,
  'client.bind_site': writing(client('party_sites', 'party_site_pages')),
  'client.archive': writing(client('clients')),
  'client.unarchive': writing(client('clients')),
  // #2642: a client's facts, each changed field's old and new value beside them;
  // #2644: or a contact's card, their name and addresses, and their role on the link.
  'record.update': writing(
    client('records', 'record_field_changes', 'people', 'person_identifiers', 'record_links'),
  ),
  'record.get': READ,
  'client.board': READ,
  // #2644: a client's contact links, brought back, ended and marked main.
  'record.link': writing(client('record_links')),
  'record.unlink': writing(client('record_links')),
  'record.set_main_contact': writing(client('record_links')),
  // #2715: a brand voice answer, the client's record and link made on the first one, each
  // changed answer's old and new value beside it; the preset's type comes with the first.
  'questionnaire.answer': writing([
    ...client('records', 'record_links', 'record_field_changes'),
    ...business('record_types', 'field_defs'),
  ]),
  'questionnaire.get': READ,
  'questionnaire.handoff': READ,
  // #2703: the business's services, read.
  'service.list': READ,
  // The business's client tags, read.
  'client_tag.list': READ,
  'client_tag.rename': writing(client('records')),
  'client_tag.delete': writing(client('records', 'record_links')),
  // #2643: a client's Xero ContactID, each change's old and new id beside it.
  'record.set_external_id': writing(client('record_external_ids', 'record_external_id_changes')),
  // #2716: one submission of the client's answers, a snapshot beside them, never changed.
  'questionnaire.submit': writing(client('questionnaire_submissions')),
  // The answers moved to a later release: a new brand voice record and its link, each carried
  // answer's change beside it, and the release's fields on the preset's type.
  'questionnaire.upgrade': writing([
    ...client('records', 'record_links', 'record_field_changes'),
    ...business('record_types', 'field_defs'),
  ]),
  'voice_pack.get': READ,
  // #2739: one round of the client's voice pack, never changed; #2934: and its page in Docs, the
  // client's folder made with the first.
  'voice_pack.publish': writing(
    client('brand_voice_packs', 'docs_folders', 'docs_pages', 'docs_page_versions'),
  ),
  // #2740: the client's grade of one sample, and its feedback, each save a row of its own.
  'voice_review.verdict': writing(client('voice_review_verdicts')),
  'voice_review.feedback': writing(client('voice_review_feedback')),
  // #4209: a refined round asked for, the review finished, and the team's read of it all.
  'voice_review.request_refinement': writing(client('voice_review_requests')),
  'voice_review.finish': writing(client('voice_review_finishes')),
  'voice_pack.mark_ready': writing(client('voice_review_finishes')),
  'voice_pack.feedback': READ,
  // #4210: a finished pack's portrait, each writing of it a row of its own.
  'voice_pack.portrait': writing(client('voice_pack_portraits')),
  // #4234: what publishing the edited page would change, and the page published as a round.
  'voice_pack.page': READ,
  'voice_pack.publish_page': writing(
    client('brand_voice_packs', 'docs_folders', 'docs_pages', 'docs_page_versions'),
  ),
  // A client's login: the invitation, which holds the client's id, and its link admit an
  // outsider (the gate's invitation class); ending it only withdraws access, a stop control
  // the gate never holds.
  'client_login.invite': { ...writing(client('invitations')), access: true },
  'client_login.resend': {
    ...writing(client('invitations', 'first_password_links', 'password_reset_tokens')),
    access: true,
  },
  'client_login.revoke': writing([
    ...client('invitations'),
    ...business('grants', 'delegations', 'actors', 'access_endings'),
  ]),
  'client_login.get': READ,
  'enquiry.list': READ,
  // A voice app space copied: the client's record, link, answers with their changes, the copied
  // submission and consent receipts; the preset's type and the unmapped answers' field come with
  // the first.
  'questionnaire.import': writing([
    ...client(
      'records',
      'record_links',
      'record_field_changes',
      'questionnaire_submissions',
      'client_voice_consents',
    ),
    ...business('record_types', 'field_defs'),
  ]),
};
