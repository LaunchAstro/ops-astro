// SPDX-License-Identifier: AGPL-3.0-only
//
// Each answer saves on its own through `questionnaire.answer` once the person has paused for
// 650 ms. Until it lands the value is kept as a draft in the tab, so a failed save loses
// nothing: the question says so, and the save of the newest edit clears it once it lands; an
// older save, landed or lost, says nothing. One question's saves go one after another, the
// latest value last; different questions save side by side. `flush`
// sends every waiting save at once and waits for all of them: the screen calls it before a
// submit and before it changes section. A preview never saves at all.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { draftStore, type Drafts } from './drafts.ts';

/** How long a person pauses before their answer saves. */
export const SAVE_PAUSE_MS = 650;

/** Said on a question whose answer did not save. */
export const KEPT_IN_BROWSER = 'Not saved. Your answer remains in this browser.';

export interface VoiceSaves {
  /** Answers typed and not saved yet, by question: the drafts this tab holds. */
  readonly drafts: Drafts;
  /** Why each question's last save did not land, by question code. */
  readonly failed: ReadonlyMap<string, string>;
  readonly edit: (code: string, answer: VoiceAnswer) => void;
  /** Sends a question's held draft again, now. */
  readonly retry: (code: string) => void;
  readonly flush: () => Promise<void>;
}

interface Options {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly version: string;
  readonly storage: Storage | null;
  /** False for a preview, an archived client or another version: nothing is sent. */
  readonly enabled: boolean;
}

/** A value to send and the number of the edit that typed it; each question numbers its edits. */
interface Queued {
  readonly answer: VoiceAnswer;
  readonly edit: number;
}

/** What one save is handed: the question and the queued value. */
type Save = (code: string, queued: Queued) => Promise<void>;

interface Queue {
  /** Waiting values, by question: the next value each question sends. */
  readonly waiting: Map<string, Queued>;
  readonly schedule: (code: string, queued: Queued) => void;
  readonly send: (code: string) => Promise<void>;
  readonly flush: () => Promise<void>;
}

/** One timer and one chain of saves per question; an unmounted queue sends nothing more. */
function useQueue(save: Save): Queue {
  const waiting = useRef(new Map<string, Queued>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const flights = useRef(new Map<string, Promise<void>>());
  useEffect(() => {
    const held = timers.current;
    return () => {
      for (const timer of held.values()) clearTimeout(timer);
      held.clear();
    };
  }, []);
  const send = useCallback(
    async (code: string): Promise<void> => {
      clearTimeout(timers.current.get(code));
      timers.current.delete(code);
      const queued = waiting.current.get(code);
      const before = flights.current.get(code) ?? Promise.resolve();
      if (queued === undefined) return await before;
      waiting.current.delete(code);
      const flight = before.then(async () => await save(code, queued));
      flights.current.set(code, flight);
      await flight;
      if (flights.current.get(code) === flight) flights.current.delete(code);
    },
    [save],
  );
  const schedule = useCallback(
    (code: string, queued: Queued): void => {
      waiting.current.set(code, queued);
      clearTimeout(timers.current.get(code));
      timers.current.set(
        code,
        setTimeout(() => void send(code), SAVE_PAUSE_MS),
      );
    },
    [send],
  );
  const flush = useCallback(async (): Promise<void> => {
    const codes = new Set([...waiting.current.keys(), ...flights.current.keys()]);
    await Promise.all([...codes].map(async (code) => await send(code)));
  }, [send]);
  return useMemo(
    () => ({ waiting: waiting.current, schedule, send, flush }),
    [schedule, send, flush],
  );
}

const without = (map: ReadonlyMap<string, string>, code: string): ReadonlyMap<string, string> =>
  new Map([...map].filter(([held]) => held !== code));

export function useVoiceSaves(options: Options): VoiceSaves {
  const { client, clientId, version, storage, enabled } = options;
  const store = useMemo(() => draftStore(storage, client.businessKey), [storage, client]);
  const [drafts, setDrafts] = useState<Drafts>(() => store.of(clientId));
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(
    () => new Map(Object.keys(store.of(clientId)).map((code) => [code, KEPT_IN_BROWSER])),
  );
  // The newest edit's number, by question. Only the save of the newest edit speaks: an older
  // one, landed or lost, leaves the draft and the message to the edit typed after it.
  const latest = useRef(new Map<string, number>());
  const save = useCallback<Save>(
    async (code, queued) => {
      const body = { clientId, version, questionCode: code, value: queued.answer };
      const result = await client.mutate('questionnaire.answer', body);
      if (queued.edit !== (latest.current.get(code) ?? 0)) return;
      if (isRefusal(result) || isUnavailable(result)) {
        setFailed((map) => new Map(map).set(code, KEPT_IN_BROWSER));
        return;
      }
      store.drop(clientId, code);
      setDrafts(store.of(clientId));
      setFailed((map) => without(map, code));
    },
    [client, clientId, version, store],
  );
  const queue = useQueue(save);
  const edit = useCallback(
    (code: string, answer: VoiceAnswer): void => {
      if (!enabled) return;
      const number = (latest.current.get(code) ?? 0) + 1;
      latest.current.set(code, number);
      store.put(clientId, code, answer);
      setDrafts(store.of(clientId));
      queue.schedule(code, { answer, edit: number });
    },
    [enabled, store, clientId, queue],
  );
  const retry = useCallback(
    (code: string): void => {
      const held = store.of(clientId)[code];
      if (!enabled || held === undefined) return;
      queue.waiting.set(code, { answer: held, edit: latest.current.get(code) ?? 0 });
      void queue.send(code);
    },
    [enabled, store, clientId, queue],
  );
  return { drafts, failed, edit, retry, flush: queue.flush };
}
