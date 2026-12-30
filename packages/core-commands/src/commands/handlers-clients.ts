// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's own writes (C60 privacy, #2316 site, #2209 archive, #2642 facts, #2644 contact
// links, #2646 service links, #2643 Xero id, #2715 brand voice answers, #2716 their submit, the move
// to a later release, and the voice app's answers copied),
// spread into `handlers.ts`'s table, which is at its line cap.

import { manageClientTag } from './client-tag-handlers.ts';
import { importReferences } from './reference-import.ts';
import { startReference, completeReference, referenceParts } from './reference-upload.ts';
import { removeClientReference } from './reference-remove.ts';
import { annotateClientReference } from './reference-annotate.ts';
import type { Handlers } from './handler-types.ts';
import type { ReferenceRequest } from './reference-requests.ts';
import { setClientArchived } from './client-archive.ts';
import { setClientPrivacy } from './client-privacy-write.ts';
import { setClientAiPermission } from './client-ai-permission-write.ts';
import { bindClientSite } from './site-bind-write.ts';
import { updateRecord } from './record-update.ts';
import { recordSetMainContact } from './contact-handlers.ts';
import { recordLink, recordUnlink } from './service-handlers.ts';
import { setRecordExternalId } from './record-external-id.ts';
import { answerQuestionnaire } from './questionnaire-answer.ts';
import { submitQuestionnaire } from './questionnaire-submit.ts';
import { upgradeQuestionnaire } from './questionnaire-upgrade.ts';
import { clientLoginAct } from './client-login.ts';
import { importQuestionnaire } from './questionnaire-import.ts';
import { publishPack } from './questionnaire-pack.ts';
import { publishPage } from './questionnaire-page.ts';
import {
  askRefinement,
  finishPack,
  portrayPack,
  reviewFeedback,
  reviewSample,
} from './questionnaire-review.ts';
import { importClient } from './client-import.ts';

export const CLIENT_HANDLERS: Handlers<
  | ReferenceRequest['command']
  | 'client.set_privacy'
  | 'client.import'
  | 'client.set_ai_permission'
  | 'client.bind_site'
  | 'client_tag.rename'
  | 'client_tag.delete'
  | 'client.archive'
  | 'client.unarchive'
  | 'record.update'
  | 'record.link'
  | 'record.unlink'
  | 'record.set_main_contact'
  | 'record.set_external_id'
  | 'questionnaire.answer'
  | 'questionnaire.submit'
  | 'questionnaire.upgrade'
  | 'client_login.invite'
  | 'client_login.resend'
  | 'client_login.revoke'
  | 'questionnaire.import'
  | 'voice_pack.publish'
  | 'voice_review.verdict'
  | 'voice_review.feedback'
  | 'voice_review.request_refinement'
  | 'voice_review.finish'
  | 'voice_pack.mark_ready'
  | 'voice_pack.publish_page'
  | 'voice_pack.portrait'
> = {
  'client.import': importClient,
  'reference.import': importReferences,
  'reference.upload_start': startReference,
  'reference.upload_parts': referenceParts,
  'reference.upload_complete': completeReference,
  'reference.remove': removeClientReference,
  'reference.annotate': annotateClientReference,
  'client.set_privacy': setClientPrivacy,
  'client.set_ai_permission': setClientAiPermission,
  'client.bind_site': bindClientSite,
  'client.archive': setClientArchived,
  'client_tag.rename': manageClientTag,
  'client_tag.delete': manageClientTag,
  'client.unarchive': setClientArchived,
  'record.update': async (tx, context, request) => await updateRecord(tx, context, request),
  'record.link': recordLink,
  'record.unlink': recordUnlink,
  'record.set_main_contact': recordSetMainContact,
  'record.set_external_id': setRecordExternalId,
  'questionnaire.answer': answerQuestionnaire,
  'questionnaire.submit': submitQuestionnaire,
  'questionnaire.upgrade': upgradeQuestionnaire,
  'client_login.invite': clientLoginAct,
  'client_login.resend': clientLoginAct,
  'client_login.revoke': clientLoginAct,
  'questionnaire.import': importQuestionnaire,
  'voice_pack.publish': publishPack,
  'voice_review.verdict': reviewSample,
  'voice_review.feedback': reviewFeedback,
  'voice_review.request_refinement': askRefinement,
  'voice_review.finish': finishPack,
  'voice_pack.mark_ready': finishPack,
  'voice_pack.publish_page': publishPage,
  'voice_pack.portrait': portrayPack,
};
