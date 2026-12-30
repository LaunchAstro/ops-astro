// SPDX-License-Identifier: AGPL-3.0-only
//
// Website edits pause for 650 ms, then save in order. Pending edits retain their operation ids
// in this tab. A failed save stays queued and prevents submit. A lost answer keeps its id, so
// Try again replays it; a refusal is an answer, so its id goes and Try again is a new save (the
// server answers a known id with the refusal it stored). A departed page sends nothing further
// and never restores storage that sign-out cleared; at sign-out the waiting saves are handed over
// (`registerPendingWrites`), as the brand voice form does. While a failed read has the form off
// the page the queue is paused: a save on its way is still heard, and what came due goes when the
// form is back, or at sign-out.
//
// A waiting answer never goes by itself over a different one a read has brought since
// (`newer-answers.ts`): it is held, sign-out included, until the person chooses. Signing out
// names its question first, as its words would go (`leaving.tsx`, #3988). Keeping theirs
// sends it under a new id, as an earlier send under the old one may have landed before the other
// answer did, and the server would only repeat what it said then. Taking the other sends nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VoiceDefinition } from '../../../../../packages/core-records/src/voice/definition.ts';
import type {
  VoiceAnswer,
  VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import {
  isRefusal,
  isUnavailable,
  type CallResult,
  type OperationsClient,
} from '../../operations/client.ts';
import { registerPendingWrites } from '../../session/pending-writes.ts';
import { sessionGeneration, tabOwnerGeneration } from '../../session/token.ts';
import { moment } from '../brand-voice/use-voice-saves.ts';
import { websiteDrafts, type PendingAnswer } from './drafts.ts';
import { NewerAnswers, questionWords, type Landed, type SavedRead } from './newer-answers.ts';

export interface WebsiteSaveOptions {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly version: string;
  readonly storage: Storage | null;
  readonly enabled: boolean;
  /** The form is off the page while its read fails: nothing new is sent until it is back. */
  readonly paused?: boolean;
  /** The saved answers as last read, for telling somebody else's from the one typed over. */
  readonly read?: SavedRead | null;
  /** The questions, so that ticks are compared in any order. */
  readonly definition?: VoiceDefinition;
}
export interface WebsiteSaves {
  readonly drafts: VoiceAnswers;
  /** The answers this page saved, drawn over any read asked for before they landed. */
  readonly landed: ReadonlyMap<string, Landed>;
  readonly failed: ReadonlyMap<string, string>;
  readonly pending: boolean;
  /** Somebody else's answer to each question whose waiting answer the person must choose about. */
  readonly choices: ReadonlyMap<string, VoiceAnswer>;
  /** `choices` as they stand now, for a press that has waited since it was drawn. */
  readonly undecided: () => readonly string[];
  readonly edit: (code: string, answer: VoiceAnswer) => void;
  /** Saves the waiting answer over somebody else's, once. */
  readonly keep: (code: string) => void;
  /** Puts the waiting answer away for somebody else's. */
  readonly take: (code: string) => void;
  readonly retry: (code: string) => void;
  /** Sends every waiting save it may; false when one is still waiting. */
  readonly flush: () => Promise<boolean>;
}
const KEPT = 'Not saved. Your answer remains in this browser.';

/**
 * Whether an answer ends its operation id. A refusal does, but "too busy" is said before the
 * server looks the id up, so it says nothing of an earlier send and the id stays.
 */
export const endsId = (result: CallResult<unknown>): boolean =>
  isRefusal(result) && result.code !== 'QUOTA_EXCEEDED';

// oxlint-disable-next-line max-lines-per-function -- one scoped queue owns its serial flight and lifecycle
export function useWebsiteSaves(options: WebsiteSaveOptions): WebsiteSaves {
  const { client, grantKey, clientId, version, storage, enabled, paused = false } = options;
  const store = useMemo(
    () => websiteDrafts(storage, client.businessKey, grantKey, clientId, version),
    [storage, client, grantKey, clientId, version],
  );
  const waiting = useRef<Map<string, PendingAnswer> | null>(null);
  waiting.current ??= store.read();
  const queue = waiting.current;
  const [drafts, setDrafts] = useState<VoiceAnswers>(() =>
    Object.fromEntries([...queue].map(([code, held]) => [code, held.answer])),
  );
  const [landed, setLanded] = useState<ReadonlyMap<string, Landed>>(() => new Map());
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(
    () => new Map([...queue.keys()].map((code) => [code, KEPT])),
  );
  // oxlint-disable-next-line no-useless-undefined -- React requires the initial ref value
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flight = useRef<Promise<boolean> | null>(null);
  const alive = useRef(true);
  const epoch = useRef(0);
  const allowed = useRef(enabled);
  allowed.current = enabled;
  const sending = enabled && !paused;
  const sends = useRef(sending);
  sends.current = sending;
  // A save came due while none could be sent.
  const owed = useRef(false);
  const told = useRef<NewerAnswers | null>(null);
  told.current ??= new NewerAnswers(() => queue, options.definition);
  const newer = told.current;
  const read = options.read ?? null;
  if (read !== null && newer.learn(read)) owed.current = true;
  const owner = useRef({ session: sessionGeneration(), person: tabOwnerGeneration() });
  const mine = useCallback(
    () =>
      alive.current &&
      owner.current.session === sessionGeneration() &&
      owner.current.person === tabOwnerGeneration(),
    [],
  );
  const current = useCallback(() => mine() && sends.current, [mine]);
  /** `current`, and when not, what came due is owed. */
  const due = useCallback((): boolean => {
    if (current()) return true;
    owed.current = true;
    return false;
  }, [current]);
  useEffect(() => {
    alive.current = true;
    epoch.current += 1;
    return () => {
      alive.current = false;
      epoch.current += 1;
      clearTimeout(timer.current);
    };
  }, []);
  const refresh = useCallback(() => {
    store.write(queue);
    setDrafts(Object.fromEntries([...queue].map(([code, held]) => [code, held.answer])));
  }, [store, queue]);
  const unfailed = useCallback((code: string): void => {
    setFailed((now) => new Map([...now].filter(([held]) => held !== code)));
  }, []);
  /** What a save's result does to the queue; the new id its answer waits under, if refused. */
  const heard = useCallback(
    (code: string, sent: PendingAnswer, result: CallResult<unknown>): string | null => {
      const lost = isRefusal(result) || isUnavailable(result);
      if (!lost) {
        const own = { answer: sent.answer, at: moment() };
        newer.landed(code, own);
        setLanded((now) => new Map(now).set(code, own));
      }
      const waits = queue.get(code);
      if (waits?.operationId !== sent.operationId) {
        // Typed on since: what waits now is over the answer that has just landed.
        if (!lost && waits !== undefined) queue.set(code, { ...waits, over: [sent.answer] });
        refresh();
        return null;
      }
      const fresh = endsId(result) ? client.newOperationId() : null;
      if (fresh !== null) queue.set(code, { ...waits, operationId: fresh });
      if (!lost) {
        queue.delete(code);
        newer.settle(code);
      }
      refresh();
      if (lost) setFailed((now) => new Map(now).set(code, KEPT));
      else unfailed(code);
      return fresh;
    },
    [client, queue, newer, refresh, unfailed],
  );
  const send = useCallback(
    async (code: string, { answer, operationId }: PendingAnswer) =>
      await client.mutate(
        'questionnaire.answer',
        { clientId, version, form: 'website_onboarding', questionCode: code, value: answer },
        { operationId },
      ),
    [client, clientId, version],
  );
  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    if (!due()) return false;
    if (flight.current !== null) return await flight.current;
    const generation = epoch.current;
    const run = async (): Promise<boolean> => {
      const attempted = new Set<string>();
      while (current() && epoch.current === generation) {
        const next = [...queue].find(
          ([each, { operationId }]) =>
            !attempted.has(operationId) && newer.standing(each) === undefined,
        );
        if (next === undefined) break;
        const [code, held] = next;
        attempted.add(held.operationId);
        queue.set(code, newer.sent(code, held));
        newer.out.add(code);
        // oxlint-disable-next-line no-await-in-loop -- one save at a time, newest edits last
        const result = await send(code, held);
        newer.out.delete(code);
        if (!mine() || epoch.current !== generation) return false;
        const fresh = heard(code, held, result);
        if (fresh !== null) attempted.add(fresh);
      }
      return due() && queue.size === 0;
    };
    const running = run();
    flight.current = running;
    try {
      return await running;
    } finally {
      if (flight.current === running) flight.current = null;
    }
  }, [queue, newer, send, heard, mine, current, due]);
  const { definition } = options;
  /** The questions whose waiting answer sign-out would leave unsent. */
  const heldBack = useCallback((): readonly string[] => {
    if (!mine() || !allowed.current) return [];
    const codes = [...queue.keys()].filter((code) => newer.standing(code) !== undefined);
    return definition === undefined ? codes : questionWords(definition, codes);
  }, [mine, queue, newer, definition]);
  const asked = read?.asked;
  useEffect(() => {
    if (!sending || !owed.current) return;
    owed.current = false;
    void flush();
  }, [sending, asked, flush]);
  useEffect(
    () =>
      registerPendingWrites(
        client,
        () => {
          if (!mine() || !allowed.current) return;
          const held = [...queue].filter(([code]) => newer.standing(code) === undefined);
          if (held.length === 0) return;
          const before = flight.current;
          clearTimeout(timer.current);
          epoch.current += 1;
          return async (signal) => {
            await before?.catch(() => false);
            for (const [code, waits] of held) {
              if (signal.aborted) return;
              // oxlint-disable-next-line no-await-in-loop -- one save at a time, in queue order
              await send(code, waits);
            }
          };
        },
        heldBack,
      ),
    [client, queue, newer, send, mine, heldBack],
  );
  const edit = useCallback(
    (code: string, answer: VoiceAnswer): void => {
      if (!current()) return;
      const over = queue.get(code)?.over ?? [newer.saved(code)];
      queue.set(code, { answer, operationId: client.newOperationId(), over });
      refresh();
      unfailed(code);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 650);
    },
    [client, queue, newer, refresh, unfailed, flush, current],
  );
  const choose = (code: string, keep: boolean): void => {
    const theirs = newer.asked(code);
    const held = queue.get(code);
    if (!current() || theirs === undefined || held === undefined) return;
    if (keep) {
      const operationId = client.newOperationId();
      queue.set(code, { answer: held.answer, operationId, over: [theirs] });
    } else queue.delete(code);
    newer.settle(code);
    refresh();
    unfailed(code);
    if (keep) void flush();
  };
  const undecided = (): readonly string[] =>
    [...queue.keys()].filter((code) => newer.asked(code) !== undefined);
  const choices = new Map<string, VoiceAnswer>();
  for (const code of enabled ? queue.keys() : []) {
    const theirs = newer.asked(code);
    if (theirs !== undefined) choices.set(code, theirs);
  }
  return {
    drafts: enabled ? drafts : {},
    landed,
    // Trying again would send nothing while the choice stands open.
    failed: new Map(enabled ? [...failed].filter(([code]) => !choices.has(code)) : []),
    pending: enabled && queue.size > 0,
    choices,
    undecided,
    edit,
    keep: (code) => choose(code, true),
    take: (code) => choose(code, false),
    retry: () => void flush(),
    flush,
  };
}
