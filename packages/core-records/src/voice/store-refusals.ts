// SPDX-License-Identifier: AGPL-3.0-only
//
// What the questionnaire stores answer when they write nothing: the refusal's shape, and the one
// refusal they all share, for a client that is not this business's. Another business's client, an
// id naming nothing and a record that is no client read alike. Each store keeps its own words for
// an archived client. Not exported from any barrel.

import { refuseCommand, type CommandRefusal } from '../register.ts';

export type Refused = { readonly ok: false; readonly refusal: CommandRefusal };

export const refusing = (refusal: CommandRefusal): Refused => ({ ok: false, refusal });

export const CLIENT_NOT_FOUND: CommandRefusal = refuseCommand(
  'NOT_FOUND',
  ['clientId'],
  ['No client of this business has that id.'],
);
