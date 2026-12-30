// SPDX-License-Identifier: AGPL-3.0-only
//
// What the media gate may be asked, by whom, and what its answers read as
// (#4003). A request is `{ op, operands, budgetMs }`, exactly. The operands'
// own bounds are custody's (`object-operands.ts`), checked there before
// anything is signed; this file holds what is the gate's alone:
//
// - Each caller has its own list. The API uploads, completes, removes and
//   signs; the scanner signs a read and nothing else. The bucket's settings
//   (`locate`, `lifecycle`) are nobody's: the gate's key does not reach them.
// - The API's read is an attachment, lives at most 60 seconds, and names the
//   tag its object must still carry: the tag of the bytes the scan saw.
// - The budget is relative, since two machines' clocks differ.
//
// The reply is custody's own message. The caller takes only an exact one: any
// other is an outcome nobody knows, never a refusal.

import {
  isInt,
  MOST_AHEAD_MS,
  OBJECT_GRACE_MS,
  type ObjectOutcome,
} from '../../packages/core-custody/src/media-gate.ts';

/** The longest budget one ask may have, and how long past it its caller still waits: custody's own. */
export const MOST_BUDGET_MS: number = MOST_AHEAD_MS;
export const GRACE_MS: number = OBJECT_GRACE_MS;

export type Caller = 'api' | 'scanner';
export type Reply = Readonly<Record<string, unknown>>;

export interface GateAsk {
  readonly op: string;
  /** Custody's operands for `op`, whose bounds custody checks. */
  readonly operands: Reply;
  readonly budgetMs: number;
  /** The tag the object must still carry before its read is signed: every API read has one. */
  readonly tag?: string;
}

/** Most bytes of a request: every ask but a completion of some 850 parts is far below it. */
export const MOST_REQUEST_BYTES = 4_096;
/** Most bytes of an answer: a range is up to 1 MiB in base64, any other a short document. */
const MOST_RANGE_ANSWER_BYTES = 1_500_000;
const MOST_ANSWER_BYTES = 64 * 1024;
export const mostAnswerBytes = (op: string): number =>
  op === 'range' ? MOST_RANGE_ANSWER_BYTES : MOST_ANSWER_BYTES;

const ASKS: Readonly<Record<Caller, ReadonlySet<string>>> = {
  api: new Set([
    'open',
    'sign_part',
    'list',
    'complete',
    'head',
    'range',
    'abort',
    'remove',
    'sign_read',
  ]),
  scanner: new Set(['sign_read']),
};
/** The names custody's message carries beside its operands: an operand may not be one of them. */
const ENVELOPE: ReadonlySet<string> = new Set(['type', 'id', 'op', 'credentialRef', 'deadlineAt']);

const MOST_API_READ_SECONDS = 60;
const MOST_SCANNER_READ_SECONDS = 300;
const MOST_ASKED_SECONDS = 3_600;
const TAG = /^[A-Za-z0-9-]{1,128}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, ...names: string[]): boolean =>
  Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name));

/** The API's read: an attachment of the object with this tag, its life cut to the gate's most. */
function apiRead(
  operands: Record<string, unknown>,
): Pick<GateAsk, 'operands' | 'tag'> | 'malformed' {
  const { key, lifeSeconds, disposition, tag } = operands;
  if (
    !hasExactly(operands, 'key', 'lifeSeconds', 'disposition', 'tag') ||
    !isInt(lifeSeconds, 1, MOST_ASKED_SECONDS) ||
    disposition !== 'attachment' ||
    typeof tag !== 'string' ||
    !TAG.test(tag)
  )
    return 'malformed';
  return {
    operands: { key, lifeSeconds: Math.min(lifeSeconds, MOST_API_READ_SECONDS), disposition },
    tag,
  };
}

/** What `caller` asks, or why it is no request: out of form, or not this caller's to ask. */
export function gateAsk(value: unknown, caller: Caller): GateAsk | 'malformed' | 'forbidden' {
  if (!isRecord(value) || !hasExactly(value, 'op', 'operands', 'budgetMs')) return 'malformed';
  const { op, operands, budgetMs } = value;
  if (typeof op !== 'string' || !isRecord(operands) || !isInt(budgetMs, 1, MOST_BUDGET_MS))
    return 'malformed';
  if (!ASKS[caller].has(op)) return 'forbidden';
  if (Object.keys(operands).some((name) => ENVELOPE.has(name))) return 'malformed';
  if (op !== 'sign_read') return { op, operands, budgetMs };
  if (caller === 'api') {
    const read = apiRead(operands);
    return read === 'malformed' ? read : { op, budgetMs, ...read };
  }
  return hasExactly(operands, 'key', 'lifeSeconds') &&
    isInt(operands['lifeSeconds'], 1, MOST_SCANNER_READ_SECONDS)
    ? { op, operands, budgetMs }
    : 'malformed';
}

/** Refused before anything was signed or sent. */
export const GATE_REFUSED: Reply = { type: 'refused', code: 'GATE_REFUSED' };
/** The gate failed in a way it does not name: what it did is unknown. */
export const GATE_UNAVAILABLE: Reply = { type: 'unavailable' };

const REFUSALS: ReadonlySet<unknown> = new Set([
  'GATE_REFUSED',
  'CUSTODY_REQUEST_MALFORMED',
  'SEND_LAPSED',
]);
const FAULTS: ReadonlySet<unknown> = new Set([
  'timeout',
  'network',
  'redirect',
  'too_large',
  'forbidden',
  'lapsed',
  'malformed',
  'status',
  'withheld',
]);

/** A reply as the caller's outcome; anything but an exact reply at its own status is `lost`. */
export function outcomeOf(status: number, value: unknown): ObjectOutcome {
  if (!isRecord(value)) return { kind: 'lost' };
  const { type, answer, fault, sent, code } = value;
  if (status === 200 && type === 'object_answer' && hasExactly(value, 'type', 'answer'))
    return isRecord(answer) ? { kind: 'answer', answer } : { kind: 'lost' };
  if (
    status === 200 &&
    type === 'object_fault' &&
    hasExactly(value, 'type', 'fault', 'sent') &&
    FAULTS.has(fault) &&
    typeof sent === 'boolean'
  )
    return { kind: 'fault', fault: String(fault), sent };
  if (
    status >= 400 &&
    status < 500 &&
    type === 'refused' &&
    hasExactly(value, 'type', 'code') &&
    REFUSALS.has(code)
  )
    return { kind: 'refused', code: String(code) };
  return { kind: 'lost' };
}
