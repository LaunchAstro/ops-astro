// SPDX-License-Identifier: AGPL-3.0-only

/** Resend retains an idempotency key for 24 hours. Leave an hour for clock/network uncertainty. */
export const MAIL_UNCERTAIN_MS: number = 23 * 60 * 60 * 1000;
const DELAYS = [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000];

export type MailOutcome =
  | { readonly kind: 'accepted'; readonly messageId: string }
  | { readonly kind: 'unsent'; readonly retryAfterMs?: number }
  | { readonly kind: 'uncertain' }
  | { readonly kind: 'permanent' };

export type MailDecision =
  | { readonly state: 'accepted'; readonly messageId: string }
  | { readonly state: 'cancelled' | 'held' }
  | { readonly state: 'pending'; readonly nextAt: number; readonly uncertainSince: number | null };

/** An ambiguous older attempt stays ambiguous even when a later request is refused. */
export function decideMailRetry(input: {
  readonly now: number;
  readonly attempt: number;
  readonly expiresAt: number;
  readonly firstPossibleAt: number;
  readonly uncertainSince: number | null;
  readonly outcome: MailOutcome;
}): MailDecision {
  const { now, outcome, expiresAt, firstPossibleAt, attempt } = input;
  if (outcome.kind === 'accepted') return { state: 'accepted', messageId: outcome.messageId };
  const uncertainSince =
    input.uncertainSince ?? (outcome.kind === 'uncertain' ? firstPossibleAt : null);
  if (outcome.kind === 'permanent')
    return { state: uncertainSince === null ? 'cancelled' : 'held' };
  if (expiresAt <= now) return { state: uncertainSince === null ? 'cancelled' : 'held' };
  const backoff = DELAYS[Math.min(Math.max(0, attempt - 1), DELAYS.length - 1)] ?? 86_400_000;
  const nextAt =
    now + Math.max(backoff, outcome.kind === 'unsent' ? (outcome.retryAfterMs ?? 0) : 0);
  if (uncertainSince !== null && nextAt >= uncertainSince + MAIL_UNCERTAIN_MS) {
    return { state: 'held' };
  }
  if (nextAt >= expiresAt) return { state: uncertainSince === null ? 'cancelled' : 'held' };
  return { state: 'pending', nextAt, uncertainSince };
}
