// SPDX-License-Identifier: AGPL-3.0-only
//
// `time.running` (#636): the caller's own running timer, on whatever task. A
// person who lost `task:read` on the task their timer runs against could not
// find it in the app, since only `task.read` carried it, yet `time.stop` may
// still end it (ORCH57). The statement names the caller's person in this
// business and reads no task row, so the answer is the entry's own fields
// (its task's identifier, its id and its start) and nothing of the task. No
// subject record: the read is about the caller. A caller holding no live
// grant is refused, as `time.stop` would refuse them.

import { readOwnRunningTimer } from '../../../core-records/src/index.ts';
import { refuseCommand } from '../commands/refusal.ts';
import { readCapabilities } from './capabilities.ts';
import type { ReadRow } from './read-row.ts';

const NO_GRANT_AT_ALL = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

export const TIME_READS: { readonly 'time.running': ReadRow<'time.running'> } = {
  'time.running': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'self',
    outsiderNotFound: false,
    serve: async (tx, session) =>
      (await readCapabilities(tx, session)).grants.length > 0
        ? { ok: true, running: await readOwnRunningTimer(tx, session.personId) }
        : NO_GRANT_AT_ALL,
  },
};
