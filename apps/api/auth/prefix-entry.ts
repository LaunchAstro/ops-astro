// SPDX-License-Identifier: AGPL-3.0-only
//
// The two prefixes at the door, a person's and an agent's (`app.ts`).

import { refuseCommand, type CommandRefusal } from '../../../packages/core-commands/src/index.ts';
import { NO_AGENT_FIXES, NO_MEMBERSHIP_FIXES } from '../../../packages/core-records/src/index.ts';

/**
 * What one prefix does differently at the door: whose login table it records
 * a body refusal against, and what a key that resolves to no business answers.
 */
export interface Entry {
  readonly owner: 'person_login' | 'agent_login';
  readonly unresolved: () => CommandRefusal;
}

// A key that names no business answers with the fixes the prefix's own login
// resolution gives a caller the business does not know, imported rather than
// copied, so the two cannot be told apart or drift apart.
// `tests/api/admission-enumeration.test.ts` compares the bytes.
export const PERSON: Entry = {
  owner: 'person_login',
  unresolved: () => refuseCommand('AUTH_NO_MEMBERSHIP', [], NO_MEMBERSHIP_FIXES),
};
export const AGENT: Entry = {
  owner: 'agent_login',
  unresolved: () => refuseCommand('AUTH_NO_AGENT_IDENTITY', [], NO_AGENT_FIXES),
};
