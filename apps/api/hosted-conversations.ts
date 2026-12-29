// SPDX-License-Identifier: AGPL-3.0-only
//
// The idle sweep over conversations (AW-03, `sweepConversations`) where the API
// is a hosted function. `server.ts` runs it on a timer of its own; a function has
// no process that stays up, so it runs beside the reconciliation pass
// (`function.ts`): a request to the environment's own host waits it out, because
// an instance may be frozen once it answers. The function is its place, as each
// purge writes an audit event and only the API holds the keys that seal one.
//
// It runs after the reconciliation pass, on a connection of its own, over the
// same businesses and with a shorter deadline, so a request that meets both
// waits at most the two after each other.
//
// **Off until it is switched on.** `CONVERSATION_SWEEP` unset or `off` does
// nothing. `wrap-ups` writes the wrap-up of each quiet conversation and deletes
// nothing. `purge` also deletes each body whose window has passed, which cannot
// be undone. Any other value stops the start, so a misspelling is never a
// deletion and never a silence.
//
// **A few at a time.** One round writes at most `FEW` wrap-ups and purges `FEW`
// bodies in a business, starts nothing after `ROUND_START_MS` and ends by
// `ROUND_WAIT_MS`. Each transaction, a look or one conversation's write, has
// `EACH_MS` of its own within that, so a conversation another session holds, or a
// look that finds much to weigh, takes its share and no more: a statement running
// then is cancelled and its transaction rolls back whole. A round that found work is followed by the
// next a minute later, otherwise an hour later. Each instance keeps its own
// clock; two that meet are ordered by the conversation's row lock, and the
// second finds the work done.
//
// A failure is logged by its cause alone (`sweepRound`): never a business, a
// conversation, a title, a body or an error's text.

import { sweepConversations, type SweepReport } from '../../packages/core-commands/src/index.ts';
import {
  connect,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/index.ts';
import { withRuntimeKeys, type RuntimeKeys } from '../../packages/core-runtime/src/index.ts';
import { CONVERSATION_SWEEP_EVERY_MS, sweepRound } from './conversation-sweeper.ts';
import { passUntil } from './pass-deadline.ts';
import { parseRecoveryScope, RECOVERY_SCOPE_SETTING } from './recovery-entry.ts';

/** The checkout the function was bundled from, which `scripts/ops/release.ts` writes in. */
declare const OPS_ASTRO_API_BUILD: string | undefined;
const BUILD = typeof OPS_ASTRO_API_BUILD === 'string' ? OPS_ASTRO_API_BUILD : 'not-bundled';

export const CONVERSATION_SWEEP_SETTING = 'CONVERSATION_SWEEP';
const MODES = ['off', 'wrap-ups', 'purge'] as const;
export type ConversationSweepMode = (typeof MODES)[number];

/** At most this many conversations of each kind, in one business, in one round. */
export const FEW = 5;
/** Nothing starts in a round after this long, and the round is over after `ROUND_WAIT_MS`. */
export const ROUND_START_MS = 900;
export const ROUND_WAIT_MS = 1_500;
/** Work was found: the next round comes this soon. */
export const MORE_AFTER_MS = 60_000;
/** The longest one transaction of a round runs. A lock wait has no limit of its own under a deadline. */
export const EACH_MS = 400;

/** The setting's mode; throws for a value it does not know, naming the setting and never the value. */
export function conversationSweepMode(value: string | undefined): ConversationSweepMode {
  const asked = value === undefined || value === '' ? 'off' : value;
  const mode = MODES.find((each) => each === asked);
  if (mode === undefined) {
    throw new Error(`${CONVERSATION_SWEEP_SETTING} must be off, wrap-ups or purge.`);
  }
  return mode;
}

const NOTHING: SweepReport = {
  wrapped: [],
  purged: [],
  held: [],
  failed: [],
  windowUnreadable: false,
};

export interface HostedSweepOptions {
  readonly mode: ConversationSweepMode;
  /** The deployment's business keys (`RECOVERY_BUSINESS_KEYS`). */
  readonly businessKeys: readonly string[];
  /** The API's own build, recorded on each wrap-up. */
  readonly codeRevision: string;
  readonly database: Database;
  readonly lookup: AdminConnection;
  readonly keys: RuntimeKeys;
  /** The clock the rounds are paced by; the wall clock unless a case sets one. */
  readonly now?: () => number;
}

/** One round's limits, and whether it left or found work for the next. */
interface Round {
  readonly deadline: number;
  readonly starts: AbortSignal;
  more: boolean;
}

/**
 * What a request waits on: the round in flight, or a new one when it is due. Never throws, so no
 * request fails for it.
 */
// oxlint-disable-next-line max-lines-per-function -- one round's state and its three steps share it
export function hostedConversationSweep(options: HostedSweepOptions): () => Promise<void> {
  const { mode, businessKeys, database, lookup } = options;
  if (mode === 'off' || businessKeys.length === 0) return async () => await Promise.resolve();
  const now = options.now ?? Date.now;
  let due = 0;
  let first = 0;
  let running: Promise<void> | undefined;
  let round: Round = { deadline: 0, starts: AbortSignal.abort(), more: false };

  /** The database, each transaction on it over within `EACH_MS` and never past the round's end. */
  const brief: Database = {
    ...database,
    withBusiness: async (businessId, run, asked) =>
      await database.withBusiness(businessId, run, {
        ...asked,
        deadline: Math.min(round.deadline, Date.now() + EACH_MS),
      }),
  };

  const sweep = sweepRound(database, {
    codeRevision: options.codeRevision,
    businesses: async () => {
      const { resolveBusiness } = passUntil(round.deadline, database, lookup);
      const ids: string[] = [];
      // The first business moves on each round, so one with much to do holds up no other for good.
      for (let at = 0; at < businessKeys.length; at += 1) {
        const key = businessKeys[(first + at) % businessKeys.length] as string;
        // oxlint-disable-next-line no-await-in-loop -- one key after another, under one deadline
        const id = await resolveBusiness(key);
        // A key that names no business is the reconciliation pass's to report.
        if (id !== undefined) ids.push(id);
      }
      first += 1;
      return ids;
    },
    sweep: async (_database, request) => {
      if (round.starts.aborted) {
        round.more = true;
        return NOTHING;
      }
      const report = await sweepConversations(brief, {
        ...request,
        limit: FEW,
        purge: mode === 'purge',
        signal: round.starts,
      });
      if (report.wrapped.length > 0 || report.purged.length > 0) round.more = true;
      return report;
    },
  });

  const run = async (): Promise<void> => {
    round = {
      deadline: Date.now() + ROUND_WAIT_MS,
      starts: AbortSignal.timeout(ROUND_START_MS),
      more: false,
    };
    try {
      await withRuntimeKeys(options.keys, sweep);
    } catch {
      console.error('conversation sweep: the round could not read its businesses');
    }
    due = now() + (round.more ? MORE_AFTER_MS : CONVERSATION_SWEEP_EVERY_MS);
  };
  return async () => {
    if (running === undefined && now() >= due) {
      running = run().finally(() => {
        running = undefined;
      });
    }
    if (running !== undefined) await running;
  };
}

/** The conversations' sweep over the recovery scope's businesses; switched on without one, the start stops. */
export function conversationSweep(
  settings: Readonly<Record<string, string | undefined>>,
  databaseUrl: string,
  lookup: AdminConnection,
  keys: RuntimeKeys,
): () => Promise<void> {
  const mode = conversationSweepMode(settings[CONVERSATION_SWEEP_SETTING]);
  if (mode === 'off') return async () => await Promise.resolve();
  const scope = parseRecoveryScope(settings[RECOVERY_SCOPE_SETTING]);
  if (!scope.ok) throw new Error(scope.problem);
  return hostedConversationSweep({
    mode,
    businessKeys: scope.keys,
    codeRevision: BUILD,
    database: connect(databaseUrl, { source: 'runtime' }),
    lookup,
    keys,
  });
}
