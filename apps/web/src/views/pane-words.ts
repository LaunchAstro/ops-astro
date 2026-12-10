// SPDX-License-Identifier: AGPL-3.0-only
//
// What the Agent pane says about its own last write (#2636): a refusal's
// words, or a write-off or a top-up waiting on a second person. The task page
// holds them above its read, because the reread every pane write starts draws
// the page as loading and unmounts the pane; without a host the pane holds
// them itself.
//
// Only the latest write the holder has seen begin may set them. A write still
// out when the page read again answers late, after the redrawn pane may have
// sent a newer one; its answer must not replace the newer write's words. A
// refused read of the task empties them and retires every write begun before
// it, whatever follows the refusal. The words are held with the count of the
// task's failed reads (`read-failures.ts`: every refusal or outage the tab's
// client is answered for a read of the task, by any reader, counted as it
// arrives) as it stood when their write began, and drawn only while the count
// is unchanged; the page draws again as it rises. Nothing a reader does with
// the answer after (draws it or not, turns it away, joins it to a newer read's,
// batches it with a later one) changes the count, so a write begun before it
// sets no words that can be drawn, and words it set are not drawn again. An
// outage retires them too, as on main, where the reread lost them.

import { useRef, useSyncExternalStore } from 'react';
import { failedReads, onFailedRead } from '../operations/read-failures.ts';
import type { Settlement } from '../records/use-command.ts';

/** The pane's words on its last write: a refusal, or a wait on a second person. */
export interface PaneWords {
  readonly refusal: string | null;
  readonly awaiting: string | null;
  readonly stopAwaiting: string | null;
  /**
   * Set on a decision's words: true when its refusal closed the task's decide
   * controls. While they are closed the pane draws no other decision's refusal.
   */
  readonly closes?: boolean;
}

/** The words in their hold, with the read's failure count as their write began. */
export interface HeldWords {
  readonly words: PaneWords;
  readonly failures: number;
}

/** The words as drawn, and who may set them. */
export interface PaneSay {
  /** The words, or null once a read of the task has failed since their write began. */
  readonly said: PaneWords | null;
  /** A write begins: its number, the only one whose answer may set the words now. */
  readonly begin: () => number;
  /** Set the words on write `write`'s answer, unless a later write has begun. */
  readonly say: (write: number, words: PaneWords | null) => void;
}

const none = (): number => 0;

/**
 * The words over a hold (`useHeld` on the task page, `useState` in a pane
 * alone), and the count of the task read's refusals and outages so far
 * (`useRead`'s `now().failures`; a pane alone has no read to count).
 */
export function usePaneSay(
  held: readonly [HeldWords | null, (next: HeldWords | null) => void],
  failures: () => number = none,
): PaneSay {
  const latest = useRef({ write: 0, failures: 0 });
  const [kept, set] = held;
  return {
    said: kept !== null && kept.failures === failures() ? kept.words : null,
    begin: () => {
      latest.current = { write: latest.current.write + 1, failures: failures() };
      return latest.current.write;
    },
    say: (write, words) => {
      if (write !== latest.current.write) return;
      set(words === null ? null : { words, failures: latest.current.failures });
    },
  };
}

/** The `detail.state` a command's answer carries, if any. */
const stateOf = (value: unknown): unknown =>
  typeof value === 'object' && value !== null
    ? (value as { readonly detail?: Readonly<Record<string, unknown>> }).detail?.['state']
    : undefined;

const AWAITING =
  'Your write-off is recorded. Above the four-eyes threshold a second person approves it too.';
const STOP_AWAITING =
  'Your top-up is recorded. Above the four-eyes threshold it applies when a second person approves the same amount.';

/**
 * The count of failed reads of one task in this business, under every name the
 * page has known it by (its address, then its id and key); the page draws again
 * as it rises.
 */
export function useFailedTaskReads(
  businessKey: string,
  names: readonly (string | null | undefined)[],
): () => number {
  const known = useRef(new Set<string>());
  for (const name of names) if (typeof name === 'string') known.current.add(name);
  const count = (): number => failedReads(businessKey, 'task.read', known.current);
  useSyncExternalStore(onFailedRead, count);
  return count;
}

/** What the pane says on a write's answer, or null when it says nothing. */
export function wordsOf(settlement: Settlement): PaneWords | null {
  const state = settlement.kind === 'ok' ? stateOf(settlement.value) : undefined;
  const words = {
    refusal: settlement.kind === 'ok' ? null : settlement.because,
    awaiting: state === 'awaiting_second_approver' ? AWAITING : null,
    stopAwaiting: state === 'awaiting_second' ? STOP_AWAITING : null,
  };
  return words.refusal === null && words.awaiting === null && words.stopAwaiting === null
    ? null
    : words;
}
