// SPDX-License-Identifier: AGPL-3.0-only
//
// Website edits pause for 650 ms, then save in order. Pending edits retain their operation ids
// in this tab. A failed save stays queued and prevents submit. A lost answer keeps its id, so
// Try again replays it; a refusal is an answer, so its id goes and Try again is a new save (the
// server answers a known id with the refusal it stored). A departed page sends nothing further
// and never restores storage that sign-out cleared; at sign-out the waiting saves are handed over
// (`registerPendingWrites`), as the brand voice form does.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  VoiceAnswer,
  VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { registerPendingWrites } from '../../session/pending-writes.ts';
import { sessionGeneration, tabOwnerGeneration } from '../../session/token.ts';
import { websiteDrafts, type PendingAnswer } from './drafts.ts';

export interface WebsiteSaveOptions {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly version: string;
  readonly storage: Storage | null;
  readonly enabled: boolean;
}
export interface WebsiteSaves {
  readonly drafts: VoiceAnswers;
  readonly confirmed: VoiceAnswers;
  readonly failed: ReadonlyMap<string, string>;
  readonly pending: boolean;
  readonly edit: (code: string, answer: VoiceAnswer) => void;
  readonly retry: (code: string) => void;
  readonly flush: () => Promise<boolean>;
}
const KEPT = 'Not saved. Your answer remains in this browser.';

// oxlint-disable-next-line max-lines-per-function -- one scoped queue owns its serial flight and lifecycle
export function useWebsiteSaves(options: WebsiteSaveOptions): WebsiteSaves {
  const { client, grantKey, clientId, version, storage, enabled } = options;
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
  const [confirmed, setConfirmed] = useState<VoiceAnswers>({});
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
  const owner = useRef({ session: sessionGeneration(), person: tabOwnerGeneration() });
  const current = useCallback(
    () =>
      alive.current &&
      allowed.current &&
      owner.current.session === sessionGeneration() &&
      owner.current.person === tabOwnerGeneration(),
    [],
  );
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
  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    if (!current()) return false;
    if (flight.current !== null) return await flight.current;
    const generation = epoch.current;
    const run = async (): Promise<boolean> => {
      const attempted = new Set<string>();
      while (current() && epoch.current === generation) {
        const next = [...queue].find(([, held]) => !attempted.has(held.operationId));
        if (next === undefined) break;
        const [code, held] = next;
        attempted.add(held.operationId);
        // oxlint-disable-next-line no-await-in-loop -- one save at a time, newest edits last
        const result = await client.mutate(
          'questionnaire.answer',
          { clientId, version, form: 'website_onboarding', questionCode: code, value: held.answer },
          { operationId: held.operationId },
        );
        if (!current() || epoch.current !== generation) return false;
        if (queue.get(code)?.operationId !== held.operationId) continue;
        const refused = isRefusal(result);
        const lost = refused || isUnavailable(result);
        if (refused) {
          const fresh = client.newOperationId();
          attempted.add(fresh);
          queue.set(code, { answer: held.answer, operationId: fresh });
        }
        if (!lost) {
          setConfirmed((now) => ({ ...now, [code]: held.answer }));
          queue.delete(code);
        }
        refresh();
        setFailed((now) => {
          const nextFailed = new Map(now);
          if (lost) nextFailed.set(code, KEPT);
          else nextFailed.delete(code);
          return nextFailed;
        });
      }
      return current() && queue.size === 0;
    };
    const running = run();
    flight.current = running;
    try {
      return await running;
    } finally {
      if (flight.current === running) flight.current = null;
    }
  }, [client, clientId, version, queue, refresh, current]);
  useEffect(
    () =>
      registerPendingWrites(client, () => {
        if (!current() || queue.size === 0) return;
        const held = [...queue];
        const before = flight.current;
        clearTimeout(timer.current);
        epoch.current += 1;
        return async (signal) => {
          await before?.catch(() => false);
          for (const [code, { answer, operationId }] of held) {
            if (signal.aborted) return;
            // oxlint-disable-next-line no-await-in-loop -- one save at a time, in the queue's order
            await client.mutate(
              'questionnaire.answer',
              { clientId, version, form: 'website_onboarding', questionCode: code, value: answer },
              { operationId },
            );
          }
        };
      }),
    [client, clientId, version, queue, current],
  );
  const edit = useCallback(
    (code: string, answer: VoiceAnswer): void => {
      if (!current()) return;
      queue.set(code, { answer, operationId: client.newOperationId() });
      refresh();
      setFailed((now) => new Map([...now].filter(([held]) => held !== code)));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 650);
    },
    [client, queue, refresh, flush, current],
  );
  return {
    drafts: enabled ? drafts : {},
    confirmed: enabled ? confirmed : {},
    failed: enabled ? failed : new Map(),
    pending: enabled && queue.size > 0,
    edit,
    retry: () => void flush(),
    flush,
  };
}
