// SPDX-License-Identifier: AGPL-3.0-only
//
// The five renderings of a read, and the rule that binds them: **a read that
// did not succeed draws no data at all.**
//
// The corpus names six read outcomes — loading, no-run, denied, unavailable,
// stale and ready. Five of them are states of *this* read and are rendered
// here. `stale` is not: it is a statement about a value that did arrive, so it
// belongs to the surface drawing that value, and a read cannot be both
// unresolved and stale. `no-run` is the corpus's name for the sixth case this
// module calls `empty` — an authorised collection with no rows — and the two
// are the same fact under two names, so it is drawn once.
//
// **Why `denied` and `empty` are different components and not one with a flag.**
// A denied read and an authorised empty collection look identical if you only
// have the rows: both have none. Converging them is the legacy behaviour the
// acceptance checklist singles out — "list/detail renders denied, never
// empty-success" (N2) — and the only way a person can tell them apart is if
// the product decided to tell them. A quota refusal keeps its code but offers
// the same retry as an outage. It says nothing about the reader's access.
//
// **Nothing here has a fallback to sample data** (B7). There is no `?? []` in
// this file and there must not be one: an empty array in place of a failed
// read is a success-looking lie, and it is the exact failure the honest-failure
// case exists to catch.

import { useRef, type ReactElement, type ReactNode } from 'react';
import { Banner, Empty } from '@launchastro/ui';
import type { ReadState } from '../data/authorised-read.ts';

export interface RecordStateProps<T> {
  readonly state: ReadState<T>;
  /** What this read is of, in words, for the absence copy. "task", "board". */
  readonly subject: string;
  /** Drawn only when the read succeeded with rows. */
  readonly children: (value: T) => ReactNode;
  /** Drawn instead of the default empty voice, when a surface has a better one. */
  readonly empty?: ReactNode;
  /**
   * Drawn while the read is in flight, in place of the words, when the value
   * will fill a field: a skeleton the field's shape (DS-PRIM-29, MP-1-3), so
   * the form does not jump when it arrives. The words stay for a screen reader.
   */
  readonly placeholder?: ReactNode;
  /** Offered on the failures a person can do something about. */
  readonly onRetry?: () => void;
  /**
   * Keep the last answer drawn while its re-read is in flight, so a page
   * holding an unsaved edit stays mounted under a live change (C4 live-sync
   * 4), and a page re-read on coming back to the tab does not flash or lose
   * its scroll (#1229). That answer did succeed, under this grant: a new
   * grant starts a new read with none, and a denial or an outage has already
   * dropped it. An empty answer keeps its empty voice.
   */
  readonly keep?: boolean;
}

export function RecordState<T>(props: RecordStateProps<T>): ReactElement {
  const state = props.state;
  // Whether the last answer was an empty collection, so a kept one keeps its empty voice.
  const wasEmpty = useRef(false);
  if (state.outcome === 'ready' || state.outcome === 'empty') {
    wasEmpty.current = state.outcome === 'empty';
  }

  if (state.outcome === 'loading' && props.keep === true && state.previous !== null) {
    // The same element as the ready or empty rendering below, so React keeps
    // what is under it, focus and caret included.
    return (
      <div className="readstate" data-outcome="loading" aria-busy="true">
        {wasEmpty.current ? emptyVoice(props) : props.children(state.previous)}
      </div>
    );
  }

  if (state.outcome === 'loading') {
    return (
      <div className="readstate" data-outcome="loading" role="status" aria-live="polite">
        {/* DS-PRIM-29's panel line (DR-37): the one empty state, inline. */}
        {props.placeholder === undefined ? (
          <Empty look="inline" title={`Loading the ${props.subject}…`} />
        ) : (
          <>
            <span className="visually-hidden">Loading the {props.subject}…</span>
            {props.placeholder}
          </>
        )}
      </div>
    );
  }

  if (state.outcome === 'denied' || state.outcome === 'unavailable') {
    return readFailure(state, props);
  }

  return (
    <div className="readstate" data-outcome={state.outcome}>
      {state.outcome === 'empty' ? emptyVoice(props) : props.children(state.value)}
    </div>
  );
}

function readFailure(
  state: Extract<ReadState<unknown>, { outcome: 'denied' | 'unavailable' }>,
  props: Pick<RecordStateProps<unknown>, 'subject' | 'onRetry'>,
): ReactElement {
  const busy = state.refusal?.code === 'QUOTA_EXCEEDED';
  if (state.outcome === 'denied' && !busy) {
    // One plain sentence: what the person cannot see and who can give it
    // (#2579). The server's code stays on the element for support, never in
    // the words.
    return (
      <div
        className="readstate"
        data-outcome="denied"
        data-refusal={state.refusal.code}
        role="alert"
      >
        <Empty
          title={`You don't have access to see the ${props.subject}. Ask an administrator if you need it.`}
        />
      </div>
    );
  }

  return (
    <div className="readstate" data-outcome="unavailable" data-refusal={state.refusal?.code}>
      <Banner
        tone="bad"
        lead={busy ? 'The app is busy.' : `The ${props.subject} could not be read.`}
        action={
          props.onRetry === undefined ? undefined : (
            <button className="btn" type="button" onClick={props.onRetry}>
              Try again
            </button>
          )
        }
      >
        {busy
          ? `Wait a moment, then try loading the ${props.subject} again.`
          : `${state.because} Nothing has been decided about your access. Try again.`}
      </Banner>
    </div>
  );
}

function emptyVoice<T>(props: RecordStateProps<T>): ReactNode {
  return (
    props.empty ?? (
      <Empty title={`No ${props.subject} yet.`} description="Nothing has been added to it." />
    )
  );
}
