// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's own writes by name, joined into `CommandName` in
// `command-names.ts`, which is at its line cap: C60's privacy settings,
// #2316's site and pages bound by an operator, #2209's archive, #2642's
// client record (its facts changed and read), #2644's contact links,
// #2715's brand voice questionnaire (`surface-questionnaire.ts`), #2703's
// read of the business's services, the client tags read and #2643's
// Xero contact id.
// A client's login to its questionnaire: `surface-client-login.ts`.

type QuestionnaireCommandName =
  | 'questionnaire.answer'
  | 'questionnaire.get'
  | 'questionnaire.handoff'
  | 'questionnaire.submit'
  | 'questionnaire.upgrade'
  | 'questionnaire.import'
  | 'voice_pack.get'
  | 'voice_pack.publish'
  | 'voice_review.verdict'
  | 'voice_review.feedback'
  | 'voice_review.request_refinement'
  | 'voice_review.finish'
  | 'voice_pack.mark_ready'
  | 'voice_pack.feedback'
  | 'voice_pack.page'
  | 'voice_pack.publish_page'
  | 'voice_pack.portrait';

type ClientLoginCommandName =
  'client_login.invite' | 'client_login.resend' | 'client_login.revoke' | 'client_login.get';

export type ClientCommandName =
  | 'reference.import'
  | 'reference.upload_start'
  | 'reference.upload_parts'
  | 'reference.upload_complete'
  | 'reference.annotate'
  | 'reference.remove'
  | 'reference.list'
  | 'reference.sign_read'
  | QuestionnaireCommandName
  | ClientLoginCommandName
  | 'enquiry.list'
  | 'client.import'
  | 'client.set_privacy'
  | 'client.set_ai_permission'
  | 'client.ai_permission'
  | 'client.bind_site'
  | 'client.archive'
  | 'client.unarchive'
  | 'record.update'
  | 'record.get'
  | 'record.link'
  | 'record.unlink'
  | 'record.set_main_contact'
  | 'client.board'
  | 'service.list'
  | 'client_tag.list'
  | 'client_tag.rename'
  | 'client_tag.delete'
  | 'record.set_external_id';
