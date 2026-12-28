// SPDX-License-Identifier: AGPL-3.0-only
//
// What the named owner's command (#4075) says for each answer of the database.
// A line here says what was asked and no more: none promises for a process
// that nobody asked.

import type { RecoveryState } from './owner-recovery.ts';

const REFUSALS: Readonly<Record<string, string>> = {
  'not-named': 'No owner is named here. Run the set-up.',
  'provider-step-owed':
    'Your last reset is recorded, but the sign-in service has not taken the second step off yet. The endings worker asks it again at each of its passes, while it runs.',
  'recovered-lately': 'A reset was carried out in the last 24 hours, so none can be asked for now.',
  'already-asked': 'A reset was asked for in the last ten minutes and is still waiting.',
  'not-an-active-owner': 'The named login no longer belongs to an active owner. Run the set-up.',
  'login-in-a-second-business':
    'The named login is live in a second business, so it cannot be reset here.',
  'no-second-step': 'The named login has no finished second step, so there is nothing to reset.',
};
export const inWords = (refusal: string): string =>
  REFUSALS[refusal] ?? 'The database gave a reason this command does not know.';

const MAIL: Readonly<Record<string, string>> = {
  on: 'Mail to your address on record is switched on, and the mail worker made a pass in the last five minutes. No mail was tried.',
  off: 'No mail will come: delivery is switched off. Nothing will tell you of a reset but this command.',
  stalled: 'Do not count on a mail: the mail worker has made no pass in the last five minutes.',
  'no-address': 'No mail will come: you have no confirmed address on record.',
};
export const mailInWords = (mail: string): string =>
  MAIL[mail] ?? 'Whether a mail will come is not known: do not count on one.';

const WORKER: Readonly<Record<string, string>> = {
  silent: 'the endings worker has said nothing in the last five minutes. See that it runs.',
  lapsed:
    'your last request was not carried out, though the worker stood ready. Look at its log; stopping it for six minutes and starting it again clears this.',
  'act-failed':
    'the worker tried your last request and failed. Look at its log; when the cause is found, lay the mark of its key again.',
  'no-audit-key': 'the worker runs, but its key for the record of a reset is missing.',
  'malformed-audit-key': 'the worker runs, but its key for the record of a reset is not whole.',
  'wrong-audit-key':
    'the worker runs, but its key for the record of a reset is not the one placed here.',
  'keyring-present':
    'the worker runs, but holds the main keys, which it must not. Take them out of its settings.',
  'owner-changed': 'the worker finds no active owner on the named login. Run the set-up.',
  'helper-silent':
    'the worker runs, but the function that takes the second step off at the sign-in service does not answer it.',
  database: 'the worker runs, but its database refused it. Look at its log.',
  other: 'the worker runs, but its try failed. Look at its log.',
};

/** What `reset` says before the typed word when the worker is not ready; it asks all the same. */
export const askingUnready = (state: RecoveryState): readonly string[] =>
  state.worker === 'helper-silent'
    ? [
        'A reset asked for now IS carried out, but only by half until that function answers: you are',
        'signed out everywhere, your old phone counts no more, your password alone opens your account,',
        'and no new phone can be set up. If you still have your old phone, stop here.',
      ]
    : ['You may ask all the same: a request that is not carried out changes nothing.'];

/** Why a reset would not be carried out now; nothing when the worker says that it would. */
export const notReady = (state: RecoveryState): string | undefined =>
  state.worker === 'ready'
    ? undefined
    : `NOT READY: ${WORKER[state.worker] ?? 'the worker gave a reason this command does not know.'}`;
