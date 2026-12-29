// SPDX-License-Identifier: AGPL-3.0-only
//
// The security detections (ticket S0-2, security line 9): repeated failed sign-ins,
// a permission, grant or custody change, a failed secret scan, a burst of
// cross-scope refusals, repeated webhook signature failures and unusual
// export or download volume.
//
// Each signal is counted under its own scope: the business and the person for
// sign-ins and refusals, the business and the source for webhooks, the
// business and whoever pulls the records (a person or a client's sign-in) for
// exports and downloads. One business's refusals never bring another's alert
// closer, and one client's downloads never add to another's.
// The scope is a key in memory and nothing else: the alert raised is only its
// kind, so it cannot name the business, client or person that tripped it.
// The detector holds no connection and reads no row.

import type { AlertKind } from './catalogue.ts';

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
  // #4004: the store holds another object than the one that was checked; written once for each such
  // object, by the read that found it (`noteStoredFileChanged`), and naming no file.
  | { readonly kind: 'stored-file-changed' }
  // #4004: a refused file's object, or a file being removed, is still at the store after a day;
  // written by the clean-up that owes it, and naming no file.
  | { readonly kind: 'stored-file-stuck' }
  // #4004: a file has waited over an hour for its check, naming no file; the installation's scanner
  // was not seen for a quarter of an hour; its signatures are over a day old.
  | { readonly kind: 'stored-file-waiting' }
  | { readonly kind: 'file-scanner-silent' }
  | { readonly kind: 'file-scanner-signatures-old' }
  | {
      readonly kind: 'export';
      readonly business: string;
      /** Whoever pulled the records: a person, or a client's sign-in. */
      readonly who: string;
      readonly items: number;
    };

/** One API answer, as `apps/api/app.ts` reads it off the request. */
export interface Outcome {
  /** The business key from the path; the person is the verified subject, or empty. */
  readonly business: string;
  readonly person: string;
  /** The refusal code, or undefined when the command was carried out. */
  readonly refusal: string | undefined;
  readonly command: string;
  /** Records a read handed out; zero for anything else. */
  readonly items: number;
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
  /** Events, or exported items, within the window that raise the alert. */
  readonly threshold: number;
  readonly windowMs: number;
  /** Once raised, not raised again by this signal for this long, whatever its scope. */
  readonly quietMs?: number;
}

const MINUTE = 60_000;
export const RULES: Readonly<Record<SecuritySignal['kind'], Rule>> = {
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
  // A checked file replaced or gone at the store: one signal raises, at once.
  'stored-file-changed': { alert: 'stored-file-changed', threshold: 1, windowMs: MINUTE },
  // A file that should be gone and is not: one signal raises, at once.
  'stored-file-stuck': { alert: 'stored-file-stuck', threshold: 1, windowMs: MINUTE },
  // The file scanner behind, silent or out of date: whoever writes one says it once.
  'stored-file-waiting': { alert: 'stored-file-waiting', threshold: 1, windowMs: MINUTE },
  'file-scanner-silent': { alert: 'file-scanner-silent', threshold: 1, windowMs: MINUTE },
  'file-scanner-signatures-old': {
    alert: 'file-scanner-signatures-old',
    threshold: 1,
    windowMs: MINUTE,
  },
  // A starting figure for the owner to tune: a busy person refreshing lists stays under it.
  export: { alert: 'export-volume', threshold: 5000, windowMs: 60 * MINUTE },
};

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
    case 'stored-file-changed':
    case 'stored-file-stuck':
    case 'stored-file-waiting':
    case 'file-scanner-silent':
    case 'file-scanner-signatures-old':
      return '';
  }
}

/** When each signal with a quiet time last raised, and whether that still holds the next. */
function quietTimes(
  raised: ReadonlyMap<SecuritySignal['kind'], number> | undefined,
  raisedAt: () => number,
) {
  const last = new Map(raised);
  return {
    // A raise may be noted later than the signal now read (`raisedAt`), so a kind with no
    // quiet time is never compared: every one of its alerts is raised.
    holds: (kind: SecuritySignal['kind'], at: number): boolean => {
      const { quietMs } = RULES[kind];
      return quietMs !== undefined && at - (last.get(kind) ?? Number.NEGATIVE_INFINITY) < quietMs;
    },
    raised: (kind: SecuritySignal['kind']): void => void last.set(kind, raisedAt()),
  };
}

export function createDetector(
  raise: (kind: AlertKind) => void,
  options: {
    readonly now?: () => number;
    /** Scopes held before the oldest are dropped: the live API's bound unless said. */
    readonly scopes?: number;
    /** When each signal with a quiet time last raised, for a count that starts again. */
    readonly raised?: ReadonlyMap<SecuritySignal['kind'], number>;
    /** The time a raised alert is noted at: `now` unless said. */
    readonly raisedAt?: () => number;
  } = {},
): Detector {
  const now = options.now ?? Date.now;
  const most = options.scopes ?? SWEEP_AT;
  const seen = new Map<string, { at: number; weight: number }[]>();
  const quiet = quietTimes(options.raised, options.raisedAt ?? now);

  function sweep(at: number): void {
    for (const [key, events] of seen) {
      const rule = RULES[key.slice(0, key.indexOf('\u0001')) as SecuritySignal['kind']];
      if (events.every((event) => at - event.at >= rule.windowMs)) seen.delete(key);
    }
    // A flood of live scopes: the oldest are dropped, so memory stays bounded.
    for (const key of seen.keys()) {
      if (seen.size <= most) break;
      seen.delete(key);
    }
  }

  function observe(signal: SecuritySignal): void {
    const rule = RULES[signal.kind];
    const at = now();
    const key = `${signal.kind}\u0001${scopeOf(signal)}`;
    const events = (seen.get(key) ?? []).filter((event) => at - event.at < rule.windowMs);
    events.push({ at, weight: signal.kind === 'export' ? signal.items : 1 });
    const full = events.reduce((sum, event) => sum + event.weight, 0) >= rule.threshold;
    if (full && !quiet.holds(signal.kind, at)) {
      // One alert per burst: the count starts again after it is raised.
      seen.delete(key);
      quiet.raised(signal.kind);
      raise(rule.alert);
      return;
    }
    // Held through a quiet time, never more than raises the alert once it ends.
    seen.set(key, full ? events.slice(-rule.threshold) : events);
    if (seen.size > most) sweep(at);
  }

  return { observe, tracked: () => seen.size };
}
