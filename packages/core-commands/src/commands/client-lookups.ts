// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the door asks a client's own writes, spread into `prepare.ts`'s
// TARGET_LOOKUPS (moved out for that file's line cap): at that client, party
// scope, so a grant held at one client reaches that client alone. The id is
// taken as sent and read by the handler in this business only, so a foreign
// and a fabricated id are asked alike and both answer NOT_FOUND or
// SCOPE_NOT_GRANTED as the caller's grants decide, never naming the other.

import { holderOf, type Lookup } from './review-lookups.ts';

const atClient = (field: string): Lookup => [
  field,
  (_tx, id) => Promise.resolve({ kind: 'party', id: id.toLowerCase() }),
];

/**
 * A voice pack's page (#4234) at the client its own key names. A page that is no voice pack's, a
 * foreign and a fabricated one resolve to nothing and are asked of the business alike.
 */
const PACK_PAGE_HOLDER = holderOf(
  `select 'party' as kind, client_id as id
     from public.docs_pages where business_id = $1 and id = $2 and client_id is not null`,
);

type ClientWrite =
  | 'client.set_privacy'
  | 'client.set_ai_permission'
  | 'client.bind_site'
  | 'record.create'
  | 'record.update'
  | 'record.link'
  | 'record.unlink'
  | 'record.set_main_contact'
  | 'record.set_external_id'
  | 'questionnaire.answer'
  | 'questionnaire.submit'
  | 'questionnaire.upgrade'
  | 'voice_pack.publish'
  | 'voice_review.verdict'
  | 'voice_review.feedback'
  | 'voice_review.request_refinement'
  | 'voice_review.finish'
  | 'voice_pack.mark_ready'
  | 'voice_pack.publish_page'
  | 'voice_pack.portrait'
  | 'client_login.invite'
  | 'client_login.resend'
  | 'client_login.revoke';

export const CLIENT_TARGET_LOOKUPS: Readonly<Record<ClientWrite, Lookup>> = {
  // C60: a client's privacy settings.
  'client.set_privacy': atClient('clientId'),
  'client.set_ai_permission': atClient('clientId'),
  // #2316: a client's site, bound under the key asked of that client.
  'client.bind_site': atClient('clientId'),
  // #2644: a contact made at the client the body names; a body naming none
  // (a client created) is asked of the business, as before.
  'record.create': atClient('clientRecordId'),
  // #2642: a client's facts; the client record shares the client's id.
  'record.update': atClient('recordId'),
  // #2644: a client's contact links, at the client record.
  'record.link': atClient('recordId'),
  'record.unlink': atClient('recordId'),
  'record.set_main_contact': atClient('recordId'),
  // #2643: a client's Xero ContactID, under the money key asked of that client.
  'record.set_external_id': atClient('recordId'),
  // #2715: a brand voice answer, under the key asked of that client.
  'questionnaire.answer': atClient('clientId'),
  // The submit of those answers, under the same key at that client.
  'questionnaire.submit': atClient('clientId'),
  // The answers moved to a later release, under `questionnaire:manage` at that client.
  'questionnaire.upgrade': atClient('clientId'),
  // #2739: a voice pack published, under the same key at that client.
  'voice_pack.publish': atClient('clientId'),
  // #2740: the client's own review of it, under `questionnaire:write` at that client.
  'voice_review.verdict': atClient('clientId'),
  'voice_review.feedback': atClient('clientId'),
  'voice_review.request_refinement': atClient('clientId'),
  'voice_review.finish': atClient('clientId'),
  // #4209: the team's finish, under `questionnaire:manage` at that client.
  'voice_pack.mark_ready': atClient('clientId'),
  // #4210: a finished pack's portrait, under the same key at that client.
  'voice_pack.portrait': atClient('clientId'),
  // #4234: the edited page published, under the same key at the page's client.
  'voice_pack.publish_page': ['pageId', PACK_PAGE_HOLDER],
  // A client's login, given, sent again or ended under `access:share` at that client.
  'client_login.invite': atClient('clientId'),
  'client_login.resend': atClient('clientId'),
  'client_login.revoke': atClient('clientId'),
};

/**
 * #2644: asked before the command's own lookup when the body names it. A
 * contact's card (`record.update` naming a person) is asked of the client in
 * `clientRecordId`, never of the person; the door then asks that the person
 * is that client's contact (`contact-door.ts`).
 */
export const CLIENT_FIRST_LOOKUPS: Readonly<Partial<Record<string, Lookup>>> = {
  'record.update': atClient('clientRecordId'),
};
