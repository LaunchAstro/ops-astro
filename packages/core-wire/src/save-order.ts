// SPDX-License-Identifier: AGPL-3.0-only
//
// The order of one browser page's saves (#716). A save whose answer was lost
// can reach the server after a later one was acknowledged, and nothing the page
// does can prevent it, so each save carries the page it was made on and its
// number there, counted from 1. The server keeps each page's highest number
// beside the value and leaves out a save the same page has already followed.
//
// It travels as a header, never in the body: a server from before it ignores a
// header it does not know and saves as it always did, where it would refuse a
// body field. A save without it, or with one that is not an order, is kept in
// the order it arrives: the header is never a reason to refuse a save.

export const SAVE_ORDER_HEADER = 'x-ops-astro-save-order';

export interface SaveOrder {
  /** One browser page, from its load to its end: a random id naming nobody. */
  readonly page: string;
  /** The save's number on that page: a safe whole number from 1. */
  readonly count: number;
}

const ORDER = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([1-9][0-9]{0,15})$/u;

export const saveOrderText = ({ page, count }: SaveOrder): string => `${page}.${String(count)}`;

/** The order `text` spells, or undefined when it is not one: that save has no order. */
export function saveOrderOf(text: unknown): SaveOrder | undefined {
  const [, page, digits] = (typeof text === 'string' && ORDER.exec(text)) || [];
  const count = Number(digits);
  return page !== undefined && Number.isSafeInteger(count) ? { page, count } : undefined;
}
