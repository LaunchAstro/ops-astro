// SPDX-License-Identifier: AGPL-3.0-only
//
// `enquiry.list` (#3342): one client's enquiries, spread into `READ_CATALOGUE` through
// `client-reads.ts`. A team member whose grants reach the client reads them, as `record.get`
// does; an outside party and an id out of reach are told NOT_FOUND alike. Never an agent's: a
// stranger wrote these words, and no agent may take them for an instruction.
//
// Answers about a business's standing and money (`GUARDED_ANSWERS`) go to a holder of
// `billing:manage` over the whole business alone; anyone else is told which question was
// answered, never the answer.

import {
  checkAuthority,
  clientsReached,
  isUuid,
  listEnquiries,
  subjectsOf,
} from '../../../core-records/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';

export const ENQUIRY_READS: { readonly 'enquiry.list': ReadRow<'enquiry.list'> } = {
  'enquiry.list': {
    identifiers: ['clientId'],
    parse: ({ clientId }) =>
      isUuid(clientId)
        ? { ok: true, operands: { clientId: clientId.toLowerCase() } }
        : {
            ok: false,
            refusal: invalid('clientId', 'Send clientId as a client’s id from client.list.'),
          },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    disclosed: (answer) => ('enquiries' in answer ? answer.clientId : undefined),
    async serve(tx, session, { clientId }) {
      if (!isInternalReader(session.roleKey)) return refuseNotFound();
      const subjects = subjectsOf(session);
      const reached = await clientsReached(tx, subjects, [clientId]);
      if (reached === null) {
        return refuseCommand(
          'SCOPE_NOT_GRANTED',
          [],
          ['no live grant covers it', 'ask a holder who may delegate'],
        );
      }
      if (reached.length === 0) return refuseNotFound();
      const money = await checkAuthority(tx, subjects, {
        collection: 'billing',
        action: 'manage',
        scope: { kind: 'business', id: tx.businessId },
      });
      return { ok: true, clientId, enquiries: await listEnquiries(tx, clientId, money.ok) };
    },
  },
};
