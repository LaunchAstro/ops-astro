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
// it, so no answer of one sets them again. That is checked as the write
// answers, against the read's own count of refusals and outages, which rises
// as the read accepts one, before any render: a refused page the next answer
// replaces before it is drawn still retires the write. An outage retires it
// too, so its words are not said, as on main, where the reread lost them.

import { useRef } from 'react';
import type { Settlement } from '../records/use-command.ts';

/** The pane's words on its last write: a refusal, or a wait on a second person. */
export interface PaneWords {
  readonly refusal: string | null;
  readonly awaiting: string | null;
  readonly stopAwaiting: string | null;
}

/** The words as held, and who may set them. */
export interface PaneSay {
  readonly said: PaneWords | null;
  /** A write begins: its number, the only one whose answer may set the words now. */
  readonly begin: () => number;
  /** Set the words on write `write`'s answer, unless a later write has begun or a read failed since. */
  readonly say: (write: number, words: PaneWords | null) => void;
}

const none = (): number => 0;

/**
 * The words over a hold (`useHeld` on the task page, `useState` in a pane
 * alone), and the count of the task read's refusals and outages so far
 * (`useRead`'s `now().failures`; a pane alone has no read to count).
 */
export function usePaneSay(
  held: readonly [PaneWords | null, (next: PaneWords | null) => void],
  failures: () => number = none,
): PaneSay {
  const latest = useRef({ write: 0, failures: 0 });
  const [said, set] = held;
  return {
    said,
    begin: () => {
      latest.current = { write: latest.current.write + 1, failures: failures() };
      return latest.current.write;
    },
    say: (write, words) => {
      if (write === latest.current.write && failures() === latest.current.failures) set(words);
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
