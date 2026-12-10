// SPDX-License-Identifier: AGPL-3.0-only
import { subjectsOf } from '../../../core-records/src/index.ts';
import { clientBoard } from '../../../core-records/src/clients/client-board.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';

export const CLIENT_BOARD_READS: { readonly 'client.board': ReadRow<'client.board'> } = {
  'client.board': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: true,
    async serve(tx, session) {
      if (!isInternalReader(session.roleKey)) return refuseNotFound();
      const clients = await clientBoard(tx, subjectsOf(session));
      return clients === null
        ? refuseCommand('SCOPE_NOT_GRANTED', [], ['No live grant covers the client board.'])
        : { ok: true, clients };
    },
  },
};
