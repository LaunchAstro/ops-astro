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
// the product decided to tell them. So the denied rendering states the server's
// own code, and the empty rendering says the collection is empty and does not
// apologise for it.
//
// **Nothing here has a fallback to sample data** (B7). There is no `?? []` in
// this file and there must not be one: an empty array in place of a failed
// read is a success-looking lie, and it is the exact failure the honest-failure
// case exists to catch.

import { useRef, type ReactElement, type ReactNode } from 'react';
import { Banner, Empty } from '@launchastro/ui';
import type { ReadState } from '../data/authorised-read.ts';
import { keptOutcome } from '../data/kept-reads.ts';
import { describeRefusal } from '../records/submit.ts';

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
   * dropped it. An empty answer keeps its empty voice. A read that opened
   * from a kept answer (#2596) draws it so without this.
   */
  readonly keep?: boolean;
}

export function RecordState<T>(props: RecordStateProps<T>): ReactElement {
  const state = props.state;
  const kept = keptOutcome(state);
  // Whether the last answer was an empty collection, so a kept one keeps its empty voice.
  const wasEmpty = useRef(kept === 'empty');
  if (state.outcome === 'ready' || state.outcome === 'empty') {
    wasEmpty.current = state.outcome === 'empty';
  }

  if (
    state.outcome === 'loading' &&
    (props.keep === true || kept !== null) &&
    state.previous !== null
  ) {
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

  if (state.outcome === 'denied') {
    // The server's code, verbatim. Not "something went wrong", and not a
    // friendlier word chosen by this file: a refusal a person cannot quote is
    // a refusal they cannot get help with.
    return (
      <div className="readstate" data-outcome="denied" role="alert">
        <Empty
          title={`You are not permitted to see this ${props.subject}.`}
          description={describeRefusal(state.refusal)}
          hint="This is a decision the server made. It is not an error and the list is not empty."
        />
      </div>
    );
  }

  if (state.outcome === 'unavailable') {
    // A read that could not be read is an error, said as one: DS-PRIM-30's
    // section error, the bad banner. Only a read that answered with no rows
    // is the empty state.
    return (
      <div className="readstate" data-outcome="unavailable">
        <Banner
          tone="bad"
          lead={`The ${props.subject} could not be read.`}
          action={
            props.onRetry === undefined ? undefined : (
              <button className="btn" type="button" onClick={props.onRetry}>
                Try again
              </button>
            )
          }
        >
          {state.because} Nothing has been decided about your access. Try again.
        </Banner>
      </div>
    );
  }

  if (state.outcome === 'empty') {
    return (
      <div className="readstate" data-outcome="empty">
        {emptyVoice(props)}
      </div>
    );
  }

  return (
    <div className="readstate" data-outcome="ready">
      {props.children(state.value)}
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
