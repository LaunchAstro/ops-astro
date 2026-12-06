// SPDX-License-Identifier: AGPL-3.0-only
//
// `time.mine` (#2535): the caller's own time entries started in one window,
// across every task, for the My time tab. A self read: the statement names
// the caller's person in this business, so another person's time is never
// sent (RS-VAULT-9), and each entry names its task only while the caller may
// still read that task (`readOwnTimeEntries`). No subject record: the read is
// about the caller. A caller holding no live grant is refused, as
// `time.running` and `inbox.read` refuse one.
//
// The window is the client's own local week as two zoned instants, since
// before until and at most eight days apart (a week, and a daylight-saving
// hour to spare), so no request asks for a whole history in one answer.

import { readOwnTimeEntries, subjectsOf } from '../../../core-records/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseCommand, type CommandRefusal } from '../commands/refusal.ts';
import { instant } from './agent-costs.ts';
import { readCapabilities } from './capabilities.ts';
import { isInternalReader } from './tasks.ts';
import type { ReadRow } from './read-row.ts';

const WINDOW_FIX =
  'Send since and until as ISO date-times with a zone, since before until, at most eight days apart.';

/** The longest window: eight days. */
const LONGEST_MS = 8 * 24 * 60 * 60 * 1000;

const NO_GRANT_AT_ALL = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

/** The window as the instants it names, or the refusal naming the bound at fault. */
export function parseTimeWindow(
  body: Readonly<Record<string, unknown>>,
):
  | { readonly ok: true; readonly operands: { readonly since: string; readonly until: string } }
  | { readonly ok: false; readonly refusal: CommandRefusal } {
  const since = instant(body['since']);
  if (Number.isNaN(since)) return { ok: false, refusal: invalid('since', WINDOW_FIX) };
  const until = instant(body['until']);
  if (Number.isNaN(until) || until <= since || until - since > LONGEST_MS) {
    return { ok: false, refusal: invalid('until', WINDOW_FIX) };
  }
  return {
    ok: true,
    operands: { since: new Date(since).toISOString(), until: new Date(until).toISOString() },
  };
}

export const TIME_MINE_READS: { readonly 'time.mine': ReadRow<'time.mine'> } = {
  'time.mine': {
    identifiers: [],
    parse: parseTimeWindow,
    spine: false,
    authority: 'self',
    outsiderNotFound: false,
    async serve(tx, session, window) {
      if ((await readCapabilities(tx, session)).grants.length === 0) return NO_GRANT_AT_ALL;
      const reader = {
        personId: session.personId,
        subjects: subjectsOf(session),
        internal: isInternalReader(session.roleKey),
      };
      return { ok: true, ...(await readOwnTimeEntries(tx, reader, window)) };
    },
  },
};
