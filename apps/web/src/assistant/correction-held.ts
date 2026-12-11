// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, useState } from 'react';
import type { Correction } from './correction-desks.ts';
import { refusalWords, type CorrectionAsk, type ProposePort } from './correction.ts';
import { useOrder, type Order } from './correction-order.ts';

export interface Held {
  readonly list: readonly Correction[];
  readonly refusal: string | null;
  readonly listRefusal: string | null;
  readonly busy: number;
}

export const EMPTY: Held = { list: [], refusal: null, listRefusal: null, busy: 0 };

export type Change = (key: string, move: (desk: Held) => Held) => void;
export type Amend = (key: string, correctionId: string, patch: Partial<Correction>) => void;

/** Every desk (business and grant), each changed under its own key only, and its answers' order. */
export function useHeld(): {
  readonly held: ReadonlyMap<string, Held>;
  change: Change;
  amend: Amend;
  order: Order;
  withdraw: (key: string) => void;
} {
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map());
  const sequence = useOrder();
  const withdrawn = useRef(new Map<string, number>());
  const order: Order = {
    next: sequence.next,
    lands: (key, id, nth) =>
      nth > (withdrawn.current.get(key) ?? 0) && sequence.lands(key, id, nth),
  };
  const change: Change = (key, move) => {
    setHeld((now) => new Map(now).set(key, move(now.get(key) ?? EMPTY)));
  };
  const amend: Amend = (key, id, patch) => {
    change(key, (desk) => ({
      ...desk,
      list: desk.list.map((each) => (each.correctionId === id ? { ...each, ...patch } : each)),
    }));
  };
  const withdraw = (key: string): void => {
    withdrawn.current.set(key, sequence.next());
    change(key, (desk) => ({ ...desk, list: [], refusal: null, listRefusal: null }));
  };
  return { held, change, amend, order, withdraw };
}

/** A correction just asked for, before its first read answers. */
const askedOf = (correctionId: string, ask: CorrectionAsk): Correction => ({
  correctionId,
  ask,
  state: 'requested',
  approver: null,
  versionId: null,
  verifiedForMs: 0,
  readAt: null,
  reason: null,
  refusal: null,
  reviewMissingFor: null,
  receipts: null,
});

export async function requestCorrection(
  held: ReturnType<typeof useHeld>,
  read: (key: string, id: string) => Promise<boolean>,
  key: string,
  ask: CorrectionAsk,
  port: ProposePort,
): Promise<void> {
  const { order, change } = held;
  const nth = order.next();
  const answer = await port(ask);
  if (!order.lands(key, '$request', nth)) return;
  if (!answer.ok) {
    change(key, (desk) => ({ ...desk, refusal: refusalWords(answer.code) }));
    return;
  }
  change(key, (desk) => ({
    ...desk,
    refusal: null,
    list: [askedOf(answer.correctionId, ask), ...desk.list],
  }));
  await read(key, answer.correctionId);
}
