// SPDX-License-Identifier: AGPL-3.0-only
//
// The client book and one client's record (C32, #2642) with its contacts
// (#2644) and services (#2646), spread into `READ_CATALOGUE` (moved out of
// `catalogue.ts` for its line cap).
//
// Both ask no one collection at the door (`holds-any-grant`): a caller with
// any live grant over the whole business reaches every client, and one whose
// grants reach some clients reaches those, asked inside the query
// (`clientsReached`). A caller holding nothing is refused, not shown an empty
// book. A record of a client the caller's grants do not reach, of another
// business, or of nothing answers alike, NOT_FOUND. An agent reaches neither:
// its credential's subject is held within named keys, and none names a client.

import {
  clientsReached,
  isUuid,
  listContacts,
  listServices,
  readClientRecord,
  subjectsOf,
} from '../../../core-records/src/index.ts';
import type { RecordGetResult } from '../../../core-wire/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';

export interface ClientReadOperands {
  readonly 'record.get': { readonly recordId: string };
}

/** `record.get`'s answer, as the wire names it. */
export type { RecordGetResult };

const NO_GRANT_AT_ALL = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

export const CLIENT_READS: {
  readonly 'client.list': ReadRow<'client.list'>;
  readonly 'record.get': ReadRow<'record.get'>;
} = {
  'client.list': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: false,
    async serve(tx, session) {
      // An archived client is left out: this is the list a client is picked from (#2209).
      const clients = await clientsReached(tx, subjectsOf(session), null, true);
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
      // #2644: its live contacts, and (#2646) the services it takes, read by the same reach.
      return {
        ok: true,
        record,
        contacts: await listContacts(tx, recordId),
        services: await listServices(tx, recordId),
      };
    },
  },
};
