// SPDX-License-Identifier: AGPL-3.0-only
//
// The new-task draft (MP-4-13): what a person has put on it, and the Create
// that writes it.
//
// **Kept for its person until Create or Cancel (DN-04), within their own
// signed-in session.** The draft lives in this tab's storage under the
// business and the person, so X, Escape, navigating away and a reload keep it.
// When storage is unavailable, this tab's memory keeps it across panel remounts
// until the session ends; a reload cannot retain that fallback.
// Signing out, the session ending, a business switch and another person's
// sign-in drop it (ruling ORCH57, the panel host does it). Nothing reaches the
// server until Create.
//
// **The create's identity is kept with the draft** until the outcome is known,
// with the parts answered. A part's id is the create's and its place, a new
// tag's `tag.create` its part's and `.tag`, so every run of one attempt sends
// the same ids. A reload, an unmount or an unknown answer reopens the draft
// with them: the server replays, answered parts are skipped, and a part with no
// answer stops Create. An edit writes the draft without them; a drop drops all.
//
// **Create is the task first, then each part by its own command (DN-05;
// `draft-parts.ts`).**
// `task.create` writes the task; the client, the project, the stage, the
// description, brief and priority, the category, the owner, the note, the
// tags, the subtasks and the logged time then go through `task.set_party`,
// `task.move`, `task.set_stage`, `task.update`, `task.set_category`,
// `task.assign`, `task.comment`, the tag commands, `task.create` under the new
// parent and `time.log`, so each is checked against its own permission and
// audited under its own name. The client and project go first: if either is
// refused, nothing after it is sent. A part refused once the task exists is
// named back to the person, never retried as a second task.

import { canonicaliseRichText } from '../../../../../packages/core-wire/src/index.ts';
import { currentDraft, sessionGeneration } from './draft-storage.ts';
import { draftStored, type Attempt, type TaskDraft } from './draft-storage.ts';
export type { Attempt, TaskDraft } from './draft-storage.ts';
import type { Prefill } from './task-prefill.ts';

export const emptyDraft = (clientId: string | null): TaskDraft => ({
  title: '',
  due: null,
  estimate: null,
  tags: [],
  steps: [],
  time: '',
  note: '',
  clientId,
  category: null,
  owner: null,
  why: null,
  from: null,
  timerFrom: null,
  timedMs: 0,
  boardId: null,
  stage: null,
  description: '',
  agentBrief: '',
  priority: null,
  pageLink: null,
});

/** What a draft no longer shows (#2586, and the project, #2585): cleared unless a Create is under way. */
const UNSHOWN = {
  boardId: null,
  tags: [],
  time: '',
  note: '',
  timerFrom: null,
  timedMs: 0,
  agentBrief: '',
  priority: null,
} as const satisfies Partial<TaskDraft>;

/** The draft holding only what New task shows: its project and every hidden part go (#2585, #2586). */
export const shownOnly = (draft: TaskDraft): TaskDraft => ({ ...draft, ...UNSHOWN });

/** The draft with its running timer stopped at `now`, the time it ran added; as it was if none runs. */
export function stopTimer(draft: TaskDraft, now: number): TaskDraft {
  if (draft.timerFrom === null) return draft;
  const ran = now - Date.parse(draft.timerFrom);
  const timedMs = Number.isFinite(draft.timedMs) ? draft.timedMs : 0;
  return {
    ...draft,
    timerFrom: null,
    timedMs: timedMs + (Number.isFinite(ran) ? Math.max(0, ran) : 0),
  };
}

/** A day in minutes: the most one logged entry holds, as the task timer caps it. */
const DAY_MINUTES = 1440;

/**
 * The minutes Create logs for the draft's timer, as `time.stop` rounds the
 * task timer: rounded up, never fewer than one, at most a day; 0 if it never ran.
 */
export const timedMinutes = (draft: TaskDraft): number =>
  draft.timedMs > 0 ? Math.min(DAY_MINUTES, Math.max(1, Math.ceil(draft.timedMs / 60_000))) : 0;

/**
 * A fresh draft from a door: only the name typed at it. New task opens empty
 * but for its assignee and status (#2586), so the page's guesses, its client
 * included, are not put on it; the client is picked by hand.
 */
export const prefilledDraft = (prefill: Prefill): TaskDraft => ({
  ...emptyDraft(null),
  title: prefill.title,
});

const PREFIX = 'ops-astro.task-draft.';
const keyOf = (person: string): string => `${PREFIX}${person}`;

/** A Create not yet settled: its ids, the parts answered, the revision after, those refused. */

export const newAttempt = (id: string): Attempt => ({
  id,
  parts: [],
  done: 0,
  revision: null,
  missed: [],
});

/** The draft as stored: its fields and the Create still unsettled. */
type Stored = Partial<TaskDraft> & {
  readonly attempt?: Partial<Attempt>;
  readonly sessionGeneration?: number;
};

/** Writes browser storage could not keep, cleared by the same owner cleanup. */
const unstored = new Map<string, Stored>();

function readStored(storage: Storage | null, person: string): Stored | null {
  const fallback = unstored.get(person);
  if (fallback !== undefined) return currentDraft(fallback) ? fallback : null;
  try {
    const held = storage?.getItem(keyOf(person)) ?? null;
    if (held === null) return null;
    const parsed: unknown = JSON.parse(held);
    return draftStored(parsed) && currentDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The person's kept draft from browser storage or this tab's fallback, or null. */
export function readDraft(storage: Storage | null, person: string): TaskDraft | null {
  const stored = readStored(storage, person);
  if (stored === null) return null;
  const { attempt, sessionGeneration: _generation, ...parsed } = stored;
  // A kept project goes (#2585), and so do the parts New task no longer shows
  // (#2586), so nothing unseen is written; unless a Create already under way
  // sent with them: that one finishes as its saved cursor recorded.
  const underWay = typeof attempt?.id === 'string';
  const kept = { ...emptyDraft(null), ...parsed };
  return underWay ? kept : shownOnly(kept);
}

/** The draft's Create whose outcome is not known yet, or null. */
export function readAttempt(storage: Storage | null, person: string): Attempt | null {
  const attempt = readStored(storage, person)?.attempt;
  return typeof attempt?.id === 'string' ? { ...newAttempt(attempt.id), ...attempt } : null;
}

/**
 * Keep the draft; with no `attempt`, an edit's write, any earlier attempt goes.
 * False when storage a reload can read does not hold this copy, so an older one
 * may come back instead; absent or blocked storage brings nothing back.
 */
export function keepDraft(
  storage: Storage | null,
  person: string,
  draft: TaskDraft,
  attempt: Attempt | null = null,
): boolean {
  if (draftProblem(storage, person) !== null) return false;
  const stored: Stored = {
    ...draft,
    sessionGeneration: sessionGeneration(),
    ...(attempt === null ? {} : { attempt }),
  };
  unstored.set(person, stored);
  try {
    if (storage === null) return true;
    const serialised = JSON.stringify(stored);
    storage.setItem(keyOf(person), serialised);
    if (storage.getItem(keyOf(person)) === serialised) {
      unstored.delete(person);
      return true;
    }
  } catch {
    // Keep the fallback across remounts when browser storage cannot write.
  }
  try {
    storage?.getItem(keyOf(person));
    return false;
  } catch {
    return true;
  }
}

/** Put `next` (null once settled) in place of attempt `id`, unless an edit has replaced it. */
export function saveAttempt(
  storage: Storage | null,
  person: string,
  id: string,
  next: Attempt | null,
): void {
  if (readAttempt(storage, person)?.id !== id) return;
  const draft = readDraft(storage, person);
  if (draft !== null) keepDraft(storage, person, draft, next);
}

export function dropDraft(storage: Storage | null, person: string): void {
  if (draftProblem(storage, person) !== null) return;
  discardDraft(storage, person);
}

/**
 * Cancel's discard (#1461): the person's own act removes the saved copy even
 * when it cannot be read, which `dropDraft` holds; else the next New task stays
 * refused by the same copy.
 */
export function discardDraft(storage: Storage | null, person: string): void {
  unstored.delete(person);
  try {
    storage?.removeItem(keyOf(person));
  } catch {
    // Browser storage is unavailable; the fallback has been cleared.
  }
}

/**
 * An idle end keeps the person's draft for their next sign-in (`kept-drafts.ts`):
 * it moves to the session generation the ending began, so that sign-in reads it.
 * Any other ending's drafts stay fenced off by their generation.
 */
export function carryDraft(storage: Storage | null, person: string): void {
  const now = sessionGeneration();
  // Only a draft of the session the idle end closed: an older one stays fenced off.
  const carried = (stored: Stored): Stored | null =>
    stored.sessionGeneration === now - 1 ? { ...stored, sessionGeneration: now } : null;
  const fallback = unstored.get(person);
  const moved = fallback === undefined ? null : carried(fallback);
  if (moved !== null) unstored.set(person, moved);
  try {
    const held = storage?.getItem(keyOf(person)) ?? null;
    const parsed: unknown = held === null ? null : JSON.parse(held);
    const kept = storage !== null && draftStored(parsed) ? carried(parsed) : null;
    if (kept !== null) storage?.setItem(keyOf(person), JSON.stringify(kept));
  } catch {
    // Browser storage is unavailable or the copy unreadable: nothing comes back.
  }
}

/**
 * Remove every kept draft but `person`'s own (none when signed out): a draft
 * key of another person or business is removed unread.
 */
export function dropOtherDrafts(storage: Storage | null, person: string | null): void {
  for (const owner of unstored.keys()) {
    if (owner !== person) unstored.delete(owner);
  }
  try {
    if (storage === null) return;
    const own = person === null ? null : keyOf(person);
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (key !== null && key !== own && key.startsWith(PREFIX)) storage.removeItem(key);
    }
  } catch {
    // Browser storage is unavailable; other owners' fallbacks have been cleared.
  }
}

/** A known malformed copy stays untouched; ordinary unavailable storage keeps its existing fallback. */
export function draftProblem(storage: Storage | null, person: string): string | null {
  let raw: string | null;
  try {
    raw = storage?.getItem(keyOf(person)) ?? null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    if (draftStored(JSON.parse(raw) as unknown)) return null;
  } catch {
    /* Hold the raw copy. */
  }
  return 'The saved draft could not be read, so nothing was sent. It is kept as it was.';
}

/** Validate the whole new description before Create can write its first record. */
export function normaliseDraftDescription(
  draft: TaskDraft,
):
  | { readonly ok: true; readonly draft: TaskDraft }
  | { readonly ok: false; readonly reason: string } {
  const checked = canonicaliseRichText(draft.description, 'description');
  return checked.ok ? { ok: true, draft: { ...draft, description: checked.markdown } } : checked;
}
