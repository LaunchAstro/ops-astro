// SPDX-License-Identifier: AGPL-3.0-only
//
// What custody's list holds for each place it may send to, apart from the sending (`egress.ts`), so
// a destination's own check (`research-destination.ts`) can name one without importing the sender.

import type { Extras } from './egress-routes.ts';

/** A listed origin, with any fixed headers and non-POST routes of its own (AW-13). */
export interface Destination extends Extras {
  readonly key: string;
  readonly origin: string;
}
