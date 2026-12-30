// SPDX-License-Identifier: AGPL-3.0-only
//
// The client book (C32), with each client's industry and open tasks for a team
// member, and one client's record (#2642) with its contacts (#2644), services
// (#2646) and tags, and the business's services a client's card picks from
// (#2703) and its client tags a client's tag box offers, spread into
// `READ_CATALOGUE` (moved out of `catalogue.ts` for its line cap).
//
// All of them ask no one collection at the door (`holds-any-grant`): a caller with
// any live grant over the whole business reaches every client, and one whose
// grants reach some clients reaches those, asked inside the query
// (`clientsReached`). A caller holding nothing is refused, not shown an empty
// book. A record of a client the caller's grants do not reach, of another
// business, or of nothing answers alike, NOT_FOUND. The business's services and
// client tags are read beside the book: names only, this business's alone, for
// a team member whose grants can reach a client (the whole business, or a live
// client); an outside party is told NOT_FOUND. An agent
// reaches none of them: its credential's subject is held within named keys,
// and none names a client.

import {
  brandVoiceRecordId,
  clientBook,
  clientsReached,
  isUuid,
  listBusinessClientTags,
  listBusinessServices,
  listClientTags,
  listContacts,
  listServices,
  reachesClients,
  readClientRecord,
  subjectsOf,
} from '../../../core-records/src/index.ts';
import { clientTagManagementLost } from '../commands/client-tag-authority.ts';
import { invalid } from '../commands/operands.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';
import { QUESTIONNAIRE_READS } from './questionnaire-read.ts';
import { FORM_READS } from './enquiry-forms-read.ts';
import {
  referenceCountForReader,
  // The two reference results live beside ClientReadOperands.
  REFERENCE_READS,
} from './references-read.ts';
import { CLIENT_LOGIN_READS } from './client-login-read.ts';
import { ENQUIRY_READS } from './enquiries-read.ts';
import { ONBOARDING_READS } from './onboarding-read.ts';
import {
  // SectionReadsResult takes ClientAiPermissionResult directly from core-wire.
  CLIENT_AI_PERMISSION_READS,
} from './client-ai-permission-read.ts';

const NO_GRANT_AT_ALL = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

export const CLIENT_READS: {
  readonly 'reference.list': ReadRow<'reference.list'>;
  readonly 'reference.sign_read': ReadRow<'reference.sign_read'>;
  readonly 'client.list': ReadRow<'client.list'>;
  readonly 'record.get': ReadRow<'record.get'>;
  readonly 'questionnaire.get': ReadRow<'questionnaire.get'>;
  readonly 'form.list': ReadRow<'form.list'>;
  readonly 'form.get': ReadRow<'form.get'>;
  readonly 'client_login.get': ReadRow<'client_login.get'>;
  readonly 'enquiry.list': ReadRow<'enquiry.list'>;
  readonly 'onboarding.read': ReadRow<'onboarding.read'>;
  readonly 'client.ai_permission': ReadRow<'client.ai_permission'>;
  readonly 'service.list': ReadRow<'service.list'>;
  readonly 'client_tag.list': ReadRow<'client_tag.list'>;
} = {
  // #2715: a client's brand voice questionnaire (`questionnaire-read.ts`).
  ...QUESTIONNAIRE_READS,
  ...FORM_READS,
  ...REFERENCE_READS,
  // A client's login, under `access:share` at that client (`client-login-read.ts`).
  ...CLIENT_LOGIN_READS,
  ...ENQUIRY_READS,
  ...ONBOARDING_READS,
  ...CLIENT_AI_PERMISSION_READS,
  'client.list': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: false,
    async serve(tx, session) {
      // An archived client is left out: this is the list a client is picked from (#2209).
      // A team member reads each client's industry and open tasks beside its
      // name (`clientBook`); anyone else, the names alone.
      const clients = isInternalReader(session.roleKey)
        ? await clientBook(tx, subjectsOf(session))
        : await clientsReached(tx, subjectsOf(session), null, true);
      if (clients === null) return NO_GRANT_AT_ALL;
      return { ok: true, clients };
    },
  },
  // An archived client's record is read too: it shows, and does not change.
  'record.get': {
    identifiers: ['recordId'],
    parse: ({ recordId }) =>
      isUuid(recordId)
        ? { ok: true, operands: { recordId: recordId.toLowerCase() } }
        : {
            ok: false,
            refusal: invalid('recordId', 'Send recordId as a client’s id from client.list.'),
          },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    disclosed: (answer) => ('record' in answer ? answer.record.recordId : undefined),
    async serve(tx, session, { recordId }) {
      // A client's facts are the team's: an outside party sharing one task is told nothing.
      if (!isInternalReader(session.roleKey)) return refuseNotFound();
      const reached = await clientsReached(tx, subjectsOf(session), [recordId]);
      if (reached === null) return NO_GRANT_AT_ALL;
      if (reached.length === 0) return refuseNotFound();
      const record = await readClientRecord(tx, recordId);
      if (record === undefined) return refuseNotFound();
      // #2644: its live contacts, (#2646) the services it takes and its tags, read by
      // the same reach.
      return {
        ok: true,
        record,
        contacts: await listContacts(tx, recordId),
        services: await listServices(tx, recordId),
        tags: await listClientTags(tx, recordId),
        // #2715: the client's brand voice record, through its link.
        brandVoiceRecordId: await brandVoiceRecordId(tx, recordId),
        referenceCount: await referenceCountForReader(tx, session, recordId),
      };
    },
  },
  // #2703: the business's live services by name, names only, for a team
  // member whose grants can reach a client (`reachesClients`: the whole
  // business, or a live client): a caller holding nothing, or whose grants
  // reach no client (a task alone), is refused, and an outside party sharing
  // one task is told nothing.
  'service.list': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    async serve(tx, session) {
      if (!isInternalReader(session.roleKey)) return refuseNotFound();
      if ((await reachesClients(tx, subjectsOf(session))) !== true) return NO_GRANT_AT_ALL;
      return { ok: true, services: await listBusinessServices(tx) };
    },
  },
  // The business's client tags by name, names only, the list a client's
  // tag box offers as a teammate types; never a task tag. Asked as
  // `service.list` is: a team member whose grants can reach a client.
  'client_tag.list': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    async serve(tx, session) {
      if (!isInternalReader(session.roleKey)) return refuseNotFound();
      if ((await reachesClients(tx, subjectsOf(session))) !== true) return NO_GRANT_AT_ALL;
      return {
        ok: true,
        tags: await listBusinessClientTags(tx),
        canManage: (await clientTagManagementLost(tx, session)) === undefined,
      };
    },
  },
};
