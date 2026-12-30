// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import type { CallResult } from '../../../operations/client.ts';
import { tabOwnerGeneration } from '../../../session/token.ts';
import { noteLabels, type NoteField, type ReferenceNotes } from './notes.tsx';
/* oxlint-disable max-lines-per-function -- one note queue owns its timer, journal and late-answer fence */

export interface NoteOptions {
  readonly referenceId: string;
  readonly ownerKey: string;
  readonly storage: Storage | null;
  readonly storageKey: string;
  readonly notes: ReferenceNotes;
  readonly enabled: boolean;
  readonly newOperationId: () => string;
  readonly save: (
    field: NoteField,
    value: string,
    operationId: string,
  ) => Promise<CallResult<unknown>>;
}

interface Draft {
  readonly value: string;
  readonly operationId: string;
  failed: boolean;
  /** Set by the timer, never judged by a clock: a timer may fire a moment before `Date.now()` agrees. */
  ready: boolean;
}

type Drafts = Partial<Record<NoteField, Draft>>;

function readDrafts(options: NoteOptions): Drafts {
  try {
    const all: unknown = JSON.parse(options.storage?.getItem(options.storageKey) ?? '{}');
    if (typeof all !== 'object' || all === null) return {};
    const raw: unknown = (all as Record<string, unknown>)[
      `${options.ownerKey}:${options.referenceId}`
    ];
    if (typeof raw !== 'object' || raw === null) return {};
    return Object.fromEntries(
      Object.entries(raw)
        .filter(
          ([field, value]) =>
            Object.hasOwn(noteLabels, field) &&
            typeof value === 'object' &&
            value !== null &&
            typeof value.value === 'string' &&
            typeof value.operationId === 'string',
        )
        .map(([field, value]) => [field, { ...value, failed: true }]),
    );
  } catch {
    return {};
  }
}

export function useReferenceNotes(options: NoteOptions) {
  const [restored] = useState(() => (options.enabled ? readDrafts(options) : {}));
  const [notes, setNotes] = useState<ReferenceNotes>(() => ({
    ...options.notes,
    ...Object.fromEntries(Object.entries(restored).map(([field, draft]) => [field, draft.value])),
  }));
  const pending = useRef<Drafts>(restored);
  const [, redraw] = useState(0);
  const [backupFailed, setBackupFailed] = useState(false);
  const alive = useRef(true);
  const generation = useRef(tabOwnerGeneration());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flight = useRef<Promise<void> | null>(null);
  const current = useRef(options);
  current.current = options;
  useEffect(() => {
    setNotes((before) => {
      const next = { ...options.notes };
      for (const field of Object.keys(noteLabels) as NoteField[]) {
        if (pending.current[field] !== undefined) next[field] = before[field];
      }
      return next;
    });
  }, [options.notes]);
  const owned = () => alive.current && generation.current === tabOwnerGeneration();
  const persist = (): void => {
    if (!owned()) return;
    let kept = false;
    try {
      const raw: unknown = JSON.parse(options.storage?.getItem(options.storageKey) ?? '{}');
      const all: Record<string, unknown> =
        typeof raw === 'object' && raw !== null ? { ...raw } : {};
      if (Object.keys(pending.current).length === 0)
        delete all[`${options.ownerKey}:${options.referenceId}`];
      else all[`${options.ownerKey}:${options.referenceId}`] = pending.current;
      if (options.storage !== null) {
        options.storage.setItem(options.storageKey, JSON.stringify(all));
        kept = true;
      }
    } catch {
      /* Saving can still succeed when this browser refuses a backup. */
    }
    setBackupFailed(!kept && Object.keys(pending.current).length > 0);
    redraw((value) => value + 1);
  };
  const send = (): Promise<void> => {
    if (flight.current !== null) return flight.current;
    const run = async (): Promise<void> => {
      while (owned() && current.current.enabled) {
        const next = Object.entries(pending.current).find(
          ([, draft]) => !draft.failed && draft.ready,
        );
        if (next === undefined) break;
        const [field, draft] = next;
        let result: CallResult<unknown>;
        try {
          result =
            draft.value.length > 10000
              ? { unavailable: true, because: 'Use 10,000 characters or fewer.' }
              : // oxlint-disable-next-line no-await-in-loop -- a file's saves reach the API in edit order
                await current.current.save(field as NoteField, draft.value, draft.operationId);
        } catch {
          result = { unavailable: true, because: 'The note could not be saved.' };
        }
        if (!owned()) return;
        if (pending.current[field as NoteField] !== draft) continue;
        if ('ok' in result) delete pending.current[field as NoteField];
        else draft.failed = true;
        persist();
      }
    };
    flight.current = run().finally(() => {
      flight.current = null;
    });
    return flight.current;
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    // A wait may have ended while notes were off, as during a removal that then failed (#3997).
    if (options.enabled) void send();
  }, [options.enabled]);
  const edit = (field: NoteField, value: string): void => {
    if (!current.current.enabled || !owned()) return;
    pending.current[field] = {
      value,
      operationId: options.newOperationId(),
      failed: false,
      ready: false,
    };
    setNotes((before) => ({ ...before, [field]: value }));
    persist();
    if (timer.current !== null) clearTimeout(timer.current);
    // Every edit starts the wait again, so all that is pending has waited when it ends.
    timer.current = setTimeout(() => {
      for (const draft of Object.values(pending.current)) draft.ready = true;
      void send();
    }, 650);
  };
  const flush = async (): Promise<boolean> => {
    if (timer.current !== null) clearTimeout(timer.current);
    if (!owned() || !current.current.enabled) return false;
    for (const draft of Object.values(pending.current)) {
      draft.failed = false;
      draft.ready = true;
    }
    await send();
    return owned() && Object.keys(pending.current).length === 0;
  };
  const discard = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    pending.current = {};
    persist();
  };
  const drafts = Object.values(pending.current);
  const failed = drafts.some((draft) => draft.failed);
  return {
    notes,
    backupFailed,
    edit,
    flush,
    discard,
    retry: () => {
      void flush();
    },
    status: failed
      ? backupFailed
        ? 'Not saved.'
        : 'Not saved. Your notes remain in this browser.'
      : drafts.length > 0
        ? 'Saving…'
        : 'Saved',
  };
}
