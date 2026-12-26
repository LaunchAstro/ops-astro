// SPDX-License-Identifier: AGPL-3.0-only
//
// The security detections (ticket S0-2, security line 9): repeated failed sign-ins,
// a permission, grant or custody change, a failed secret scan, a burst of
// cross-scope refusals, repeated webhook signature failures and one caller
// reading the records of unusually many clients.
//
// Each signal is counted under its own scope: the business and the person for
// sign-ins and refusals, the business and the source for webhooks, the
// business and whoever is handed the records (a person, an agent or a client's
// sign-in) for reads. One business's refusals never bring another's alert
// closer, and one caller's reads never add to another's.
// Reads are counted by their different records, not by how often (#3999): a
// page left open reads the same ones again. Their lines are in `read-kinds.ts`.
// The scope is a key in memory and nothing else: the alert raised is only its
// kind, so it cannot name the business, client or person that tripped it.
// The detector holds no connection and reads no row.

import { createHash } from 'node:crypto';
import type { AlertKind } from './catalogue.ts';
import { READ_KINDS } from './read-kinds.ts';
import type { RecordsRead } from './records-read.ts';
import { count, expire, keepNewest, type Tally } from './tally.ts';

export type SecuritySignal =
  | { readonly kind: 'sign-in-failed'; readonly business: string; readonly person: string }
  // #1452: the sign-in page's word that the provider refused a password, by its slot (`refused-password-room.ts`).
  | { readonly kind: 'password-refused'; readonly slot: string }
  | { readonly kind: 'authority-changed'; readonly business: string }
  | { readonly kind: 'secret-scan-failed' }
  | { readonly kind: 'cross-scope-refusal'; readonly business: string; readonly person: string }
  | {
      readonly kind: 'webhook-signature-failed';
      readonly business: string;
      readonly source: string;
    }
  // #1999 D3: a sign-in refused because its login is in two businesses; the installation's, naming no one.
  | { readonly kind: 'login-in-two-businesses' }
  // A renewable session's cookie two or more renewals old was presented: a copy, kept and replayed.
  | { readonly kind: 'renewal-cookie-replayed' }
  // The records a read handed out (`records-read.ts`): in the forwarder, by their marks.
  | ({
      readonly kind: 'export';
      readonly business: string;
      /** Whoever was handed the records: a person, an agent or a client's sign-in. */
      readonly who: string;
    } & RecordsRead);

/** One API answer, as `apps/api/app.ts` reads it off the request. */
export interface Outcome {
  /** The business key from the path; the person is the verified subject, or empty. */
  readonly business: string;
  readonly person: string;
  /** The refusal code, or undefined when the command was carried out. */
  readonly refusal: string | undefined;
  readonly command: string;
}

const SIGN_IN_FAILED = new Set(['AUTH_UNKNOWN_LOGIN', 'ACTOR_INACTIVE']);
// A caller refused outside its scope: a person or an agent at a business it is not in, or a grant it lacks.
const CROSS_SCOPE = new Set([
  'AUTH_NO_MEMBERSHIP',
  'AUTH_ACCESS_ENDED',
  'AUTH_NO_AGENT_IDENTITY',
  'SCOPE_NOT_GRANTED',
]);
// Who may act on what changed: a grant given, revoked or ended, a delegation
// revoked, a secret set or cleared, or a task shared with its client or unshared.
const AUTHORITY = new Set([
  'grant.revoke',
  'delegation.revoke',
  'access.grant',
  'access.grant_preset',
  'access.revoke',
  'access.end',
  'secret.set',
  'secret.clear',
  'task.share_with_client',
  'task.revoke_client_share',
]);

/** What an answer tells the detector, if anything. */
export function signalOf({
  business,
  person,
  refusal,
  command,
}: Outcome): SecuritySignal | undefined {
  if (refusal === undefined) {
    return AUTHORITY.has(command) ? { kind: 'authority-changed', business } : undefined;
  }
  if (SIGN_IN_FAILED.has(refusal)) return { kind: 'sign-in-failed', business, person };
  if (CROSS_SCOPE.has(refusal)) return { kind: 'cross-scope-refusal', business, person };
  return undefined;
}

interface Rule {
  readonly alert: AlertKind;
  readonly windowMs: number;
  /** Once raised, not raised again for this long; `quietKeyOf` says for whom. */
  readonly quietMs?: number;
}
interface Counted extends Rule {
  /** Events within the window that raise the alert. */
  readonly threshold: number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const RULES: Readonly<Record<Exclude<SecuritySignal['kind'], 'export'>, Counted>> & {
  readonly export: Rule;
} = {
  'sign-in-failed': { alert: 'sign-in-failures', threshold: 5, windowMs: 15 * MINUTE },
  // The page's own reports: counted and raised apart from what the API sees itself, and limited.
  'password-refused': {
    alert: 'refused-passwords',
    threshold: 5,
    windowMs: 15 * MINUTE,
    quietMs: 15 * MINUTE,
  },
  'authority-changed': { alert: 'authority-changed', threshold: 1, windowMs: MINUTE },
  'secret-scan-failed': { alert: 'secret-scan-failed', threshold: 1, windowMs: MINUTE },
  'cross-scope-refusal': { alert: 'cross-scope-burst', threshold: 10, windowMs: 10 * MINUTE },
  'webhook-signature-failed': {
    alert: 'webhook-signature-failures',
    threshold: 5,
    windowMs: 15 * MINUTE,
  },
  // A data error a person fixes: one signal raises, at once.
  'login-in-two-businesses': {
    alert: 'login-in-two-businesses',
    threshold: 1,
    windowMs: MINUTE,
  },
  // A replayed sign-in cookie: one signal raises, at once.
  'renewal-cookie-replayed': {
    alert: 'renewal-cookie-replayed',
    threshold: 1,
    windowMs: MINUTE,
  },
  // Different records, each kind of read with its own line (`read-kinds.ts`). One alert a day for
  // each caller and kind of read: however much more that caller takes, the first is the one to act on.
  export: { alert: 'export-volume', windowMs: 60 * MINUTE, quietMs: DAY },
};

/** How much within the window raises the signal's alert; null for a kind of read with no line. */
const thresholdOf = (signal: SecuritySignal): number | null =>
  signal.kind === 'export' ? READ_KINDS[signal.what].line : RULES[signal.kind].threshold;

/** Past this many scopes in memory, the expired ones are swept. */
const SWEEP_AT = 10_000;

export interface Detector {
  readonly observe: (signal: SecuritySignal) => void;
  /** How many scopes are held: bounded, whatever a caller sends. */
  readonly tracked: () => number;
}

/** A scope as a JSON array: no business key or subject can spell another scope. */
export function scopeOf(signal: SecuritySignal): string {
  switch (signal.kind) {
    case 'sign-in-failed':
    case 'cross-scope-refusal':
      return JSON.stringify([signal.business, signal.person]);
    case 'webhook-signature-failed':
      return JSON.stringify([signal.business, signal.source]);
    case 'export':
      return JSON.stringify([signal.business, signal.who]);
    case 'password-refused':
      return JSON.stringify(['', signal.slot]);
    case 'authority-changed':
      return signal.business;
    case 'secret-scan-failed':
    case 'login-in-two-businesses':
    case 'renewal-cookie-replayed':
      return '';
  }
}

/** What a signal is counted under: its scope, and for a read its kind of read as well. */
export const tallyKeyOf = (signal: SecuritySignal): string =>
  `${signal.kind}\u0001${signal.kind === 'export' ? signal.what : ''}\u0001${scopeOf(signal)}`;

/**
 * Whose quiet time an alert starts: everybody's for its kind of signal, but for a
 * read only that caller's for that kind of read, so nobody hides another. That
 * one is a digest, the only trace of the caller `ops.security_alert_log` keeps
 * (`scope`): the forwarder makes it from the caller's keyed digest, never from
 * the login. `raisedScope` (`outbox.ts`) works it out again for a known login.
 */
export const quietKeyOf = (signal: SecuritySignal): string =>
  signal.kind === 'export'
    ? createHash('sha256')
        .update(JSON.stringify([signal.what, signal.business, signal.who]))
        .digest('hex')
    : signal.kind;

/** When each signal with a quiet time last raised, and whether that still holds the next. */
function quietTimes(raised: ReadonlyMap<string, number> | undefined, raisedAt: () => number) {
  const last = new Map(raised);
  return {
    // A raise may be noted later than the signal now read (`raisedAt`), so a kind with no
    // quiet time is never compared: every one of its alerts is raised.
    holds: (signal: SecuritySignal, at: number): boolean => {
      const { quietMs } = RULES[signal.kind];
      const before = last.get(quietKeyOf(signal)) ?? Number.NEGATIVE_INFINITY;
      return quietMs !== undefined && at - before < quietMs;
    },
    raised: (signal: SecuritySignal): void => void last.set(quietKeyOf(signal), raisedAt()),
  };
}

/** What a signal adds: a record handed out before takes its earlier place, anything else is new. */
function* added(signal: SecuritySignal): Generator<readonly [string | symbol, number]> {
  if (signal.kind !== 'export') {
    yield [Symbol(signal.kind), 1];
    return;
  }
  for (const record of signal.records) yield [record, 1];
  const nameless = signal.items - signal.records.length;
  if (nameless > 0) yield [Symbol(signal.what), nameless];
}

export interface DetectorOptions {
  readonly now?: () => number;
  /** Scopes held before the oldest are dropped: the live API's bound unless said. */
  readonly scopes?: number;
  /** When each quiet time was last started, by `quietKeyOf`, for a count that starts again. */
  readonly raised?: ReadonlyMap<string, number>;
  /** The time a raised alert is noted at: `now` unless said. */
  readonly raisedAt?: () => number;
}

export function createDetector(
  raise: (kind: AlertKind) => void,
  options: DetectorOptions = {},
): Detector {
  const now = options.now ?? Date.now;
  const most = options.scopes ?? SWEEP_AT;
  const seen = new Map<string, Tally>();
  const quiet = quietTimes(options.raised, options.raisedAt ?? now);

  function sweep(at: number): void {
    for (const [key, tally] of seen) {
      const rule = RULES[key.slice(0, key.indexOf('\u0001')) as SecuritySignal['kind']];
      expire(tally, rule.windowMs, at);
      if (tally.size === 0) seen.delete(key);
    }
    // A flood of live scopes: the oldest are dropped, so memory stays bounded.
    for (const key of seen.keys()) {
      if (seen.size <= most) break;
      seen.delete(key);
    }
  }

  function observe(signal: SecuritySignal): void {
    const threshold = thresholdOf(signal);
    if (threshold === null) return;
    const at = now();
    const key = tallyKeyOf(signal);
    const tally: Tally = seen.get(key) ?? new Map();
    const { alert, windowMs } = RULES[signal.kind];
    const held = count(tally, added(signal), windowMs, at);
    if (held >= threshold && !quiet.holds(signal, at)) {
      // One alert per burst: the count starts again after it is raised.
      seen.delete(key);
      quiet.raised(signal);
      raise(alert);
      return;
    }
    // Held through a quiet time, never more than raises the alert once it ends.
    keepNewest(tally, threshold);
    seen.set(key, tally);
    if (seen.size > most) sweep(at);
  }

  return { observe, tracked: () => seen.size };
}
