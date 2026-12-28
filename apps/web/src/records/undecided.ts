// SPDX-License-Identifier: AGPL-3.0-only
//
// The refusals that say nothing of whether a save was stored. The server gives
// them without looking at the save, or without keeping its answer, so an
// earlier press of the same save may have been stored. A screen keeps the
// save's operation id on one of these, as it does when no answer came, and the
// next press asks for the same save again.
//
// Any other refusal ends the id. Mostly it is the server's no to this very
// save. It can also be a stored success withheld since the person's right went
// (`withheldNow` in `commands/envelope.ts`); the two look alike here, and a
// fresh refusal of that kind is stored, so a kept id would be refused for good.
//
// NOT SAFE FOR EVERY COMMAND. A few commands give one of these codes from
// inside their own work, where the server stores it, and a kept id would then
// be refused for good: a media upload past its own limit, told apart below,
// and a sign-in that ended while a media, chat or reference command waited,
// which nothing here can tell apart. Looked at, and not going that way:
// contacts, clients and their tags; Resend, Send again and ending on an
// invitation or a client's login; a subtask, a task copy, logged time, a
// comment; a review pin, whose own late check gives only codes not on this list.
// Before a screen for a media, chat or reference command uses this list, the
// server must hold no id for such an answer, or the screen must end its id on it.
//
// A code is added here by name, with where the server says it. `RATE_LIMITED`,
// the hourly limit on emails, is left out on purpose: the server stores it.

import type { WireRefusal } from '../operations/client.ts';

const UNDECIDED: ReadonlySet<string> = new Set([
  // Too many requests, charged before the save is read (`identity/quota.ts`).
  'QUOTA_EXCEEDED',
  // The sign-in was not accepted, so no command ran (`identity/login-resolution.ts`).
  'AUTH_UNKNOWN_LOGIN',
  'AUTH_NO_MEMBERSHIP',
  'AUTH_ACCESS_ENDED',
  'ACTOR_INACTIVE',
  'AUTH_SESSION_EXPIRED',
  'AUTH_SESSION_IDLE',
  'AUTH_SECOND_FACTOR_REQUIRED',
  'AUTH_CROSS_SITE',
  'AUTH_SESSION_MISMATCH',
  // The server keeps no answer for a step-up, and may be withholding a stored
  // success behind it (`IdentityStanding` in `commands/envelope.ts`).
  'STEP_UP_REQUIRED',
]);

/**
 * Whether `refusal` leaves open what became of the save. The limit on media
 * uploads has the code of too many requests, but the upload's own command gives
 * it and the server keeps it, so its id would be refused for good.
 */
export const isUndecided = (refusal: WireRefusal): boolean =>
  UNDECIDED.has(refusal.code) && refusal.names[0] !== 'mediaUploads';

/** Said beside such a refusal when an earlier press of the same addition got no answer. */
export const MAY_BE_THERE =
  'It may already be there: an earlier press got no answer. Pressing again does not make a second one.';
