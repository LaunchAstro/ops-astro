// SPDX-License-Identifier: AGPL-3.0-only
//
// The room one API instance gives the page's reports of refused passwords
// (#1452). Each address falls in one of a fixed number of slots, the same on
// every instance, and a slot passes on as many reports in the alert's window
// as raise the alert, and no more. So what an instance holds and what it
// writes stay bounded whatever is sent, and reports about one address never
// take the room of another's: a full slot has already passed enough to raise
// the alert. Two addresses that share a slot count together.

import { createHash } from 'node:crypto';
import { RULES } from './alerts/detect.ts';

/** Slots an instance holds. A few dozen people mistyping do not fill one between them. */
export const REPORT_SLOTS = 256;

const { threshold, windowMs } = RULES['password-refused'];

/** The slot `address` falls in. */
export const slotOf = (address: string): string =>
  String(createHash('sha256').update(address).digest().readUInt32BE(0) % REPORT_SLOTS);

export interface ReportRoom {
  /** The slot to report `address` under, or nothing while that slot is full. */
  readonly take: (address: string) => string | null;
  /** How many slots are held. */
  readonly held: () => number;
}

export function reportRoom(now: () => number = Date.now): ReportRoom {
  const slots = new Map<string, readonly number[]>();
  return {
    take: (address) => {
      const slot = slotOf(address);
      const at = now();
      const passed = (slots.get(slot) ?? []).filter((each) => at - each < windowMs);
      if (passed.length >= threshold) return null;
      slots.set(slot, [...passed, at]);
      return slot;
    },
    held: () => slots.size,
  };
}
