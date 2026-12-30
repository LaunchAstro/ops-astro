// SPDX-License-Identifier: AGPL-3.0-only
//
// `task.unread` (#4058): the tasks the caller is part of where a message or a
// mention waits for them. Self-scoped as `inbox.count` is: the statement names the
// caller and walks their live grants (`core-records/src/inbox/task-unread.ts`).
// Staff only, and no agent key: a client's person gets the not-found every chat
// read gives, so no staff count or title reaches one.

import { readUnreadTasks } from '../../../core-records/src/index.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import { readCapabilities } from './capabilities.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';

/** What `inbox.count` answers one who holds nothing at all. */
const NO_GRANT_AT_ALL = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

export const TASK_UNREAD_READS: { readonly 'task.unread': ReadRow<'task.unread'> } = {
  'task.unread': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'self',
    outsiderNotFound: true,
    serve: async (tx, session) => {
      if (!isInternalReader(session.roleKey) || session.credentialScope !== undefined)
        return refuseNotFound();
      return (await readCapabilities(tx, session)).grants.length === 0
        ? NO_GRANT_AT_ALL
        : { ok: true, unreadTasks: await readUnreadTasks(tx, session.personId) };
    },
  },
};
