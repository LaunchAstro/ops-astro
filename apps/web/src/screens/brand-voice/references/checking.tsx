// SPDX-License-Identifier: AGPL-3.0-only
//
// A reference file is checked for viruses after its upload, by a scanner that may be a while. What
// the page says of a file meanwhile, how it hears that the check is over, and the one line beside
// a submit, which never waits for it (#4004).
import { useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { Banner } from '@launchastro/ui';
import { useRead, type UseReadLive } from '../../../data/use-read.ts';
import type { OperationsClient } from '../../../operations/client.ts';
import {
  referencesApi,
  type ReferenceListResult,
  type ReferencesApi,
  type ReferenceSummary,
} from './api.ts';

const HOUR = 60 * 60 * 1000;
const NOT_WHOLE = "The file didn't arrive whole. Please upload it again.";
const refusedWords: Readonly<Record<string, string>> = {
  virus: "This file didn't pass the virus check and was not kept.",
  unreadable: "We couldn't check this file. If it has a password, remove it and upload again.",
  mismatch: NOT_WHOLE,
  missing: NOT_WHOLE,
};

/** What a file that is no longer uploading and not ready yet says for itself. */
export function CheckWords(props: { readonly reference: ReferenceSummary }): ReactElement | null {
  const { status, refusal, waitingSince } = props.reference;
  if (status === 'refused')
    return (
      <Banner tone="bad" lead="Not accepted.">
        {refusedWords[refusal ?? ''] ?? "This file can't be used. Please upload it again."}
      </Banner>
    );
  if (status === 'unknown') return <p>Reload this page to see how this file is going.</p>;
  if (status !== 'waiting') return null;
  const long = waitingSince !== undefined && Date.now() - Date.parse(waitingSince) >= HOUR;
  return (
    <p data-reference-check>
      {long
        ? 'The check is taking longer than usual. Your file is safe.'
        : "Being checked for viruses. You can carry on; we'll show it here when it's ready."}
    </p>
  );
}

/** The writes a page has out, and how many have ended: a list read across one may be older than it. */
export interface Writes {
  open: number;
  ended: number;
}

/** The same operations, each write counted, so a list asked for meanwhile can be told apart. */
export function countWrites(api: ReferencesApi, writes: Writes): ReferencesApi {
  const counted =
    <A extends readonly unknown[], R>(write: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      writes.open += 1;
      try {
        return await write(...args);
      } finally {
        writes.open -= 1;
        writes.ended += 1;
      }
    };
  return {
    ...api,
    start: counted(api.start),
    complete: counted(api.complete),
    annotate: counted(api.annotate),
    remove: counted(api.remove),
  };
}

const SOON = 10_000;
const LATER = 60_000;
/** Two minutes of asking soon. */
const SOON_TIMES = 12;

/** An answer about the files or the reader's right to them, not that the server is out or busy. */
const says = (answer: Awaited<ReturnType<ReferencesApi['list']>>): boolean =>
  'ok' in answer || ('refused' in answer && answer.code !== 'QUOTA_EXCEEDED');

/**
 * One ask for the list beside whatever the page is doing, and how many there have been. An answer
 * is drawn only if nothing was read or written since it was asked for, and an outage leaves the
 * list as it stands. `ask` answers false when the page was busy, so whoever asked can ask again.
 */
function useQuietAsk(
  read: UseReadLive<ReferenceListResult>,
  list: ReferencesApi['list'],
  writes: Writes | null,
) {
  const current = useRef({ read, list });
  current.current = { read, list };
  const asking = useRef<ReferencesApi['list'] | null>(null);
  const asked = useRef(0);
  const ask = useCallback(
    async (active: () => boolean): Promise<boolean> => {
      const { now, land } = current.current.read;
      const run = current.current.list;
      const before = now().state;
      // Refused: not asked for again. A busy server has said nothing about the right to it.
      if (before?.outcome === 'denied' && before.refusal.code !== 'QUOTA_EXCEEDED') return true;
      const ended = writes?.ended;
      const quiet = (): boolean => active() && now().state === before && !writes?.open;
      if (asking.current === run || before?.outcome === 'loading' || !quiet()) return false;
      asking.current = run;
      asked.current += 1;
      const answer = await run().catch(() => null);
      if (asking.current === run) asking.current = null;
      if (!quiet() || writes?.ended !== ended) return false;
      if (answer !== null && says(answer)) land(answer);
      return true;
    },
    [writes],
  );
  return { ask, asked };
}

/** A look the page was too busy for is taken again this soon. */
const ONCE_MORE = 1000;

/** Asks at once, and a moment later for as long as the page is busy. */
function useLook(ask: (active: () => boolean) => Promise<boolean>): () => void {
  const due = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (due.current !== null) clearTimeout(due.current);
      due.current = null;
    };
  }, []);
  return useCallback(() => {
    const look = async (): Promise<void> => {
      due.current = null;
      if ((await ask(() => alive.current)) || !alive.current) return;
      due.current ??= setTimeout(() => void look(), ONCE_MORE);
    };
    // One that is due already asks for this change too.
    if (due.current === null) void look();
  }, [ask]);
}

/**
 * Asks for the list again while a file in it is being checked: every 10 seconds for two minutes,
 * then every minute, and afresh when another file begins to wait. What it returns asks at once,
 * for a page that is told of a change (#4200).
 */
export function useAskAgain(
  read: UseReadLive<ReferenceListResult>,
  list: ReferencesApi['list'],
  writes: Writes | null = null,
): () => void {
  const { ask, asked } = useQuietAsk(read, list, writes);
  const { state } = read;
  const drawn = state.outcome === 'loading' ? state.previous : state.value;
  const waiting = (drawn?.references ?? [])
    .filter((row) => row.status === 'waiting')
    .map((row) => row.referenceId)
    .join(' ');
  useEffect(() => {
    if (waiting === '') return;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    let times = 0;
    const tick = async (before: number): Promise<void> => {
      // Asked meanwhile for a change the page was told of: that was this one too.
      const hidden = document.visibilityState === 'hidden';
      if (!hidden && asked.current === before) await ask(() => active);
      if (active) again();
    };
    const again = (): void => {
      const before = asked.current;
      timer = setTimeout(() => void tick(before), times < SOON_TIMES ? SOON : LATER);
      times += 1;
    };
    again();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [waiting, ask, asked]);
  return useLook(ask);
}

/** Beside a submit: how many of the reader's files are still being checked. It holds nothing up. */
export function FilesStillChecked(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}): ReactElement | null {
  const { client, clientId, grantKey } = props;
  const api = useMemo(() => referencesApi(client, clientId), [client, clientId]);
  const read = useRead<ReferenceListResult>({
    grantKey,
    run: api.list,
    deps: [client, clientId],
  });
  useAskAgain(read, api.list);
  const { state } = read;
  const drawn = state.outcome === 'loading' ? state.previous : state.value;
  const count = drawn?.references.filter((row) => row.status === 'waiting').length ?? 0;
  if (count === 0) return null;
  return (
    <p data-voice-files>
      {count === 1
        ? "1 file is still being checked; it'll follow."
        : `${String(count)} files are still being checked; they'll follow.`}
    </p>
  );
}
