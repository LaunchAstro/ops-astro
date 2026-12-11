// SPDX-License-Identifier: AGPL-3.0-only
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from 'react';
import { adoptFormerCreate } from './former-create.ts';
import type { Prefill } from './task-prefill.ts';
import {
  discardDraft,
  emptyDraft,
  keepDraft,
  prefilledDraft,
  readAttempt,
  readDraft,
  saveAttempt,
  shownOnly,
  type Attempt,
  type TaskDraft,
} from './task-draft.ts';
/** Where the draft was filed from: the page's client, if it has one, and its name for the admission line. */
export interface DraftScope {
  readonly clientId: string | null;
  readonly from: string;
  /** The page's guesses for a fresh draft (DN-02); a kept draft comes back as left. */
  readonly prefill?: Prefill;
}

export interface DraftEditorProps {
  readonly storage: Storage | null;
  readonly person: string;
  readonly scope: DraftScope;
  readonly onClose: () => void;
}
/** The draft on open, and whether it is a fresh one rather than one kept from before. */
interface Opened {
  readonly draft: TaskDraft;
  readonly fresh: boolean;
}

/**
 * The kept draft as left, given the door's typed name if it has none; else a
 * fresh, empty one. Nothing from the page goes on it, its client included
 * (#2586): the client is picked by hand.
 */
function openedDraft(props: DraftEditorProps): Opened {
  adoptFormerCreate(props.storage, props.person);
  const kept = readDraft(props.storage, props.person);
  const door = props.scope.prefill;
  if (kept !== null)
    return {
      draft:
        kept.title.trim() === '' && door !== undefined && door.title !== ''
          ? { ...kept, title: door.title }
          : kept,
      fresh: false,
    };
  const fresh = door === undefined ? emptyDraft(null) : prefilledDraft(door);
  return { draft: { ...fresh, from: props.scope.from }, fresh: true };
}

/**
 * The creator as assignee, shown on the fresh draft but not kept: it is kept
 * with the person's first edit, or at once if it answers once the draft is
 * kept, by an edit or a name typed at the door (S2621-1). Once Create has been
 * sent, nothing changes.
 */
function useGuess(props: DraftEditorProps, draft: TaskDraft, setDraft: (next: TaskDraft) => void) {
  const begun = useRef(false);
  const latest = useRef(draft);
  latest.current = draft;
  const prefill = (next: Partial<TaskDraft>): void => {
    if (begun.current) return;
    const merged = { ...latest.current, ...next };
    latest.current = merged;
    setDraft(merged);
    // Kept once the draft is: after the person's first edit or a name typed at the door;
    // never over a Create another view of this draft has sent.
    const { storage, person } = props;
    if (readDraft(storage, person) !== null && readAttempt(storage, person) === null)
      keepDraft(storage, person, merged);
  };
  return { begun, prefill };
}

/** On open, the name focused; a name typed at the door is kept like any edit. */
function useOnOpen(props: DraftEditorProps, draft: TaskDraft, attempt: Attempt | null) {
  const typed = props.scope.prefill?.title ?? '';
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => {
    name.current?.focus();
    if (typed !== '' && draft.title === typed && attempt === null)
      keepDraft(props.storage, props.person, draft);
  }, []);
  return name;
}

/** The draft as kept for the person: read once, and written on every change (DN-04). */
export function useKeptDraft(props: DraftEditorProps) {
  const descriptionStatus = useRef<import('@launchastro/ui').RichTextDraftStatus>({
    dirty: false,
    valid: true,
    saving: false,
  });
  const { storage, person } = props;
  const [opened] = useState(() => openedDraft(props));
  const [draft, setDraft] = useState<TaskDraft>(opened.draft);
  const { begun, prefill } = useGuess(props, draft, setDraft);
  const creating = useDraftAttempt(props, draft, setDraft, begun);
  const name = useOnOpen(props, draft, creating.attempt);
  const put = (next: Partial<TaskDraft>): void => {
    // A Create with no answer yet holds the draft as it sent it (U112).
    if (creating.attempt !== null) return;
    const merged = { ...draft, ...next };
    setDraft(merged);
    keepDraft(storage, person, merged);
  };
  const cancel = (): void => {
    discardDraft(storage, person);
    props.onClose();
  };
  const { fresh } = opened;
  return {
    draft,
    put,
    prefill,
    fresh,
    name,
    ...creating,
    cancel,
    descriptionStatus,
  };
}

/** The stored attempt owns retries and progress independently of the editable draft. */
function useDraftAttempt(
  props: DraftEditorProps,
  draft: TaskDraft,
  setDraft: Dispatch<SetStateAction<TaskDraft>>,
  begun: RefObject<boolean>,
) {
  const { storage, person } = props;
  const [attempt, setAttempt] = useState<Attempt | null>(() => readAttempt(storage, person));
  // Stored before Create goes out, with each part's id and count; cleared once its outcome is
  // known. An attempt storage refuses is not taken up: a reload could not bring the draft back.
  const begin = (next: Attempt, sent: TaskDraft = draft): boolean => {
    begun.current = true;
    const taken = keepDraft(storage, person, sent, next) || attempt !== null;
    if (taken) setAttempt(next);
    else keepDraft(storage, person, sent);
    return taken;
  };
  const progress = (next: Attempt): void => {
    setAttempt((held) => (held?.id === next.id ? next : held));
    saveAttempt(storage, person, next.id, next);
  };
  const settled = (id: string): void => {
    setAttempt(null);
    // A project and the hidden parts ride only with a Create under way: once it settles or is
    // let go, the draft holds none of them, so a new Create never writes them (S2621-2).
    setDraft(shownOnly);
    saveAttempt(storage, person, id, null);
  };
  // A Create another mount sent has answered: its identity is as it left it.
  const reread = (): void => {
    const now = readAttempt(storage, person);
    setAttempt(now);
    if (now === null) setDraft(shownOnly);
  };
  return { attempt, begin, progress, settled, reread };
}
