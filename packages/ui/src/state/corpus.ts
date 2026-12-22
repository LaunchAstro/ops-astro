// SPDX-License-Identifier: AGPL-3.0-only
//
// The pinned mockup's run and step labels and tones (specification 13.2,
// assets/taskrun.js and assets/taskgraph.js at revision 7066bad).
// project.ts maps stored states to the words a person sees.

/**
 * Five tones and no sixth. A sixth is a change to the design system, not a
 * slice decision ([ui-reference CONTRACT.md:105]).
 */
export type Tone = 'wait' | 'run' | 'gate' | 'done' | 'bad';

/** The mockup's eight, title case, verbatim (`assets/taskrun.js:49`). */
export type PinnedRunState =
  | 'Queued'
  | 'Triage'
  | 'Executing'
  | 'Staged'
  | 'Awaiting approval'
  | 'Live'
  | 'Rolled back'
  | 'Failed';

export const PINNED_RUN_TONE: Readonly<Record<PinnedRunState, Tone>> = {
  Queued: 'wait',
  Triage: 'wait',
  Executing: 'run',
  Staged: 'run',
  'Awaiting approval': 'gate',
  Live: 'done',
  'Rolled back': 'bad',
  Failed: 'bad',
};

/**
 * The mockup's eleven, lower case, verbatim (`assets/taskgraph.js:95`).
 *
 * **The pinned mockup carries two tone tables for these and they disagree.**
 * `assets/taskgraph.js:95` has eleven keys with `blocked: 'gate'`;
 * `assets/taskrun.js:56` has nine, missing `rejected` and `invalidated`, and
 * has `blocked: 'wait'`. The contract names the graph's table as the corpus
 * ("eleven step states ... `assets/taskgraph.js`, `JOB_WORD`"), so the graph's
 * is the one table here and the divergence is recorded in `DECISIONS.tsv`
 * rather than averaged.
 */
export type PinnedStepState =
  | 'pending'
  | 'running'
  | 'done'
  | 'blocked'
  | 'failed'
  | 'refused'
  | 'superseded'
  | 'waiting'
  | 'approved'
  | 'rejected'
  | 'invalidated';

export const PINNED_STEP_TONE: Readonly<Record<PinnedStepState, Tone>> = {
  pending: 'wait',
  running: 'run',
  done: 'done',
  blocked: 'gate',
  failed: 'bad',
  refused: 'bad',
  superseded: 'wait',
  waiting: 'gate',
  approved: 'done',
  rejected: 'bad',
  invalidated: 'wait',
};

export const PINNED_STEP_WORD: Readonly<Record<PinnedStepState, string>> = {
  pending: 'Pending',
  running: 'Running',
  done: 'Done',
  blocked: 'Blocked',
  failed: 'Failed',
  refused: 'Refused',
  superseded: 'Superseded',
  waiting: 'Waiting',
  approved: 'Approved',
  rejected: 'Rejected',
  invalidated: 'Invalidated',
};

/**
 * Three absence voices, and they must stay distinct.
 *
 * `no-rows` says there is nothing here; `input-wrong` says this input is
 * wrong; `not-built` says the product has not built this yet. The third has no
 * mockup idiom at all — the string `in-dev` does not occur anywhere in the
 * pinned mockup, because it ships populated demonstration data — so it is
 * adopted from the Hub's `.in-dev` with its own acceptance rather than as an
 * inherited authority ([ui-reference CONTRACT.md:176]).
 */
export type AbsenceVoice = 'no-rows' | 'input-wrong' | 'not-built';
