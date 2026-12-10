// SPDX-License-Identifier: AGPL-3.0-only
import { METHODS } from './egress-routes.ts';
import type { OutboundRequest, SendGate } from './egress.ts';

/** End five seconds before the reservation, leaving time to record the answer. */
export const endBy = (at: number, lifeMs: number): number => Math.floor(at + lifeMs - 5_000);

/** A send deadline, noting the write; absent when omitted and null when malformed. */
export function sendGateOf(
  at: unknown,
  reply: (body: Record<string, unknown>) => void,
): SendGate | undefined | null {
  if (at === undefined) return;
  if (typeof at !== 'number' || !Number.isSafeInteger(at)) return null;
  return { deadlineAt: at, onWritten: () => reply({ type: 'written' }) };
}

/** Ordinary dispatch bounds completion; dispatchBefore only bounds the write. */
export function timeoutLeft(
  request: OutboundRequest,
  gate: SendGate | undefined,
  bounded: boolean,
): number {
  return !bounded || gate === undefined
    ? request.timeoutMs
    : Math.min(request.timeoutMs, gate.deadlineAt - Date.now());
}

/** Exactly these keys: a request naming a header, an origin or anything else is refused whole. */
const REQUEST_KEYS = 'body,destination,maxResponseBytes,method,path,timeoutMs';

/** The longest delay a timer keeps: past it, or below one, a deadline is no request. */
const LONGEST_DEADLINE_MS = 2_147_483_647;

export function isRequest(value: unknown): value is OutboundRequest {
  if (typeof value !== 'object' || value === null) return false;
  const shape = value as Record<string, unknown>;
  const deadline = shape['timeoutMs'];
  return (
    Object.keys(shape).toSorted().join() === REQUEST_KEYS &&
    typeof shape['destination'] === 'string' &&
    typeof shape['path'] === 'string' &&
    (METHODS as readonly unknown[]).includes(shape['method']) &&
    typeof shape['body'] === 'string' &&
    typeof deadline === 'number' &&
    Number.isInteger(deadline) &&
    deadline >= 1 &&
    deadline <= LONGEST_DEADLINE_MS &&
    typeof shape['maxResponseBytes'] === 'number'
  );
}
