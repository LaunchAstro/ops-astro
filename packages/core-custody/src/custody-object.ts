// SPDX-License-Identifier: AGPL-3.0-only
//
// The caller's side of a media store call through custody: the message it
// sends, the outcome it reads back and how long it waits. The deadline is one
// absolute time on this machine's clock. Custody writes nothing past it; this
// side stops waiting a short grace after it, and a call custody never answered
// by then is `expired`: sent or not, nobody here knows (`object-message.ts`
// is custody's own side).

import type { Exchange } from './custody-exchange.ts';

/** What a media store call through custody came to. */
export type ObjectOutcome =
  | { readonly kind: 'answer'; readonly answer: Readonly<Record<string, unknown>> }
  /** Custody refused it before signing anything: nothing was sent. */
  | { readonly kind: 'refused'; readonly code: string }
  /** Sent or not as `sent` says; a call that was sent has an outcome nobody knows. */
  | { readonly kind: 'fault'; readonly fault: string; readonly sent: boolean }
  /** No answer by the deadline and its grace, or custody's process gone: the outcome is unknown. */
  | { readonly kind: 'expired' }
  | { readonly kind: 'lost' };

/** How long past a call's deadline this side still waits for custody's answer. */
export const OBJECT_GRACE_MS = 1_000;

/**
 * A media store call custody builds, signs and sends itself with the `sigv4`
 * credential `credentialRef` names, its operands checked there. Nothing is
 * written after `deadlineAt`; this side stops waiting a grace after it and
 * answers `expired`.
 */
export type ObjectCall = (
  credentialRef: string,
  op: string,
  operands: Readonly<Record<string, unknown>>,
  deadlineAt: number,
) => Promise<ObjectOutcome>;

/** Custody's reply to an `object` message as its outcome; past the deadline, a missing one is expired. */
function objectOutcomeOf(
  reply: Record<string, unknown> | 'lost',
  deadlineAt: number,
): ObjectOutcome {
  if (reply === 'lost') return Date.now() >= deadlineAt ? { kind: 'expired' } : { kind: 'lost' };
  if (
    reply['type'] === 'object_answer' &&
    typeof reply['answer'] === 'object' &&
    reply['answer'] !== null
  )
    return { kind: 'answer', answer: reply['answer'] as Record<string, unknown> };
  if (reply['type'] === 'object_fault')
    return { kind: 'fault', fault: String(reply['fault']), sent: reply['sent'] !== false };
  return { kind: 'refused', code: String(reply['code']) };
}

/** The `object` call over one custody process's exchange. */
export function objectCallOn(exchange: Exchange): ObjectCall {
  return async (credentialRef, op, operands, deadlineAt) =>
    objectOutcomeOf(
      await exchange(
        { ...operands, type: 'object', credentialRef, op, deadlineAt },
        { expireAt: deadlineAt + OBJECT_GRACE_MS },
      ),
      deadlineAt,
    );
}
