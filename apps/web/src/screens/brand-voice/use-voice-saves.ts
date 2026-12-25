// SPDX-License-Identifier: AGPL-3.0-only
//
// Each answer saves on its own through `questionnaire.answer` once the person has paused for
// 650 ms. Until it lands the value is kept in memory and, where available, tab storage:
// a failed save keeps the newest value and says so. The newest successful save clears it; an
// older save, landed or lost, says nothing. One question's saves go one after another, the
// latest value last; different questions save side by side. `flush`
// sends every waiting save at once and waits for all of them: the screen calls it before it
// changes section. `saveAll`, before a submit, sends every answer this tab still holds, a failed
// one included, and says which are not saved after it (#3814). A page left with a save on its way
// and opened again waits its turn, so an older answer never lands over a newer one. Sign-out detaches pending writes before clearing
// the session and drains them under a deadline. A preview never saves at all.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { draftStore, type Drafts, type DraftStore } from './drafts.ts';
import { VoiceSaveQueue, type Save } from './save-queue.ts';
import { registerPendingWrites } from '../../session/pending-writes.ts';
import { sessionGeneration } from '../../session/token.ts';

/** How long a person pauses before their answer saves. */
export { SAVE_PAUSE_MS } from './save-queue.ts';

/** Said on a question whose answer did not save. */
export const KEPT_IN_BROWSER = 'Not saved. Your answer remains in this browser.';
export const KEPT_ON_PAGE = 'Not saved. Your answer remains on this page until you leave it.';

export interface VoiceSaves {
  /** Answers typed and not saved yet, by question: the drafts this tab holds. */
  readonly drafts: Drafts;
  /** Why each question's last save did not land, by question code. */
  readonly failed: ReadonlyMap<string, string>;
  readonly edit: (code: string, answer: VoiceAnswer) => void;
  /** Sends a question's held draft again, now. */
  readonly retry: (code: string) => void;
  readonly flush: () => Promise<void>;
  /** Saves every answer held here; the questions still not saved, or null once the session ended. */
  readonly saveAll: () => Promise<readonly string[] | null>;
  /** The answers this page saved, drawn over any read asked for before they landed. */
  readonly landed: ReadonlyMap<string, Landed>;
}

/** An answer this page saved, and when it landed on this tab's own count (`moment`). */
export interface Landed {
  readonly answer: VoiceAnswer;
  readonly at: number;
}

let moments = 0;
/** The next number of this tab's count: what came first, whatever the clock says. */
export const moment = (): number => {
  moments += 1;
  return moments;
};

const turns = new WeakMap<OperationsClient, Map<string, Promise<unknown>>>();
/** One question's sends one after another, whichever page of this tab began them. */
async function inTurn<T>(
  client: OperationsClient,
  key: string,
  send: () => Promise<T>,
): Promise<T> {
  const mine = turns.get(client) ?? new Map<string, Promise<unknown>>();
  turns.set(client, mine);
  const before = mine.get(key);
  const turn = before === undefined ? send() : before.then(send, send);
  mine.set(key, turn);
  try {
    return await turn;
  } finally {
    if (mine.get(key) === turn) mine.delete(key);
  }
}

interface Options {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly version: string;
  readonly storage: Storage | null;
  /** False for a preview, an archived client or another version: nothing is sent. */
  readonly enabled: boolean;
}

const without = (map: ReadonlyMap<string, string>, code: string): ReadonlyMap<string, string> =>
  new Map([...map].filter(([held]) => held !== code));

function useQueue(
  options: Options,
  store: DraftStore,
  save: Save,
  latest: ReadonlyMap<string, number>,
): VoiceSaveQueue {
  const { client, clientId, version, enabled } = options;
  const queue = useMemo(() => new VoiceSaveQueue(save, store.current), [store, clientId, version]);
  queue.save = save;
  useEffect(() => {
    queue.active = true;
    return () => {
      queue.active = false;
      queue.stop();
    };
  }, [queue]);
  useEffect(
    () =>
      registerPendingWrites(client, () =>
        queue.capture(
          new Map(
            Object.entries(enabled ? store.of(clientId) : {}).map(([code, answer]) => [
              code,
              { answer, edit: latest.get(code) ?? 0 },
            ]),
          ),
        ),
      ),
    [client, clientId, enabled, latest, queue, store],
  );
  return queue;
}

function useDraftStore({ storage, client }: Options): DraftStore {
  const generation = sessionGeneration();
  return useMemo(
    () => draftStore(storage, client.businessKey),
    [storage, client.businessKey, generation],
  );
}

export function useVoiceSaves(options: Options): VoiceSaves {
  const { client, clientId, version, enabled } = options;
  const store = useDraftStore(options);
  const [drafts, setDrafts] = useState<Drafts>(() => store.of(clientId));
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(
    () => new Map(Object.keys(store.of(clientId)).map((code) => [code, KEPT_IN_BROWSER])),
  );
  const [landed, setLanded] = useState<ReadonlyMap<string, Landed>>(() => new Map());
  // The newest edit's number, by question. Only the save of the newest edit speaks: an older
  // one, landed or lost, leaves the draft and the message to the edit typed after it.
  const latest = useRef(new Map<string, number>());
  const save = useCallback<Save>(
    async (code, queued, signal) => {
      const body = { clientId, version, questionCode: code, value: queued.answer };
      const result = await inTurn(client, `${clientId} ${code}`, async () => {
        // The wait for an earlier page's save may have outlasted this session, or its drain.
        const over = signal === undefined ? !store.current() : signal.aborted;
        return over ? null : await client.mutate('questionnaire.answer', body);
      });
      if (result === null || !store.current() || queued.edit !== (latest.current.get(code) ?? 0))
        return;
      if (isRefusal(result) || isUnavailable(result)) {
        setFailed((map) =>
          new Map(map).set(code, store.keptInTab(clientId, code) ? KEPT_IN_BROWSER : KEPT_ON_PAGE),
        );
        return;
      }
      store.drop(clientId, code, queued.answer);
      setLanded((map) => new Map(map).set(code, { answer: queued.answer, at: moment() }));
      setDrafts(store.of(clientId));
      setFailed((map) => without(map, code));
    },
    [client, clientId, version, store],
  );
  const queue = useQueue(options, store, save, latest.current);
  const edit = useCallback(
    (code: string, answer: VoiceAnswer): void => {
      if (!enabled || !store.current()) return;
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
      if (!enabled || !store.current() || held === undefined) return;
      queue.waiting.set(code, { answer: held, edit: latest.current.get(code) ?? 0 });
      void queue.send(code);
    },
    [enabled, store, clientId, queue],
  );
  const saveAll = async (): Promise<readonly string[] | null> => {
    for (const [code, answer] of Object.entries(enabled ? store.of(clientId) : {})) {
      if (!queue.holds(code)) {
        queue.waiting.set(code, { answer, edit: latest.current.get(code) ?? 0 });
      }
    }
    await queue.flush();
    return store.current() ? Object.keys(store.of(clientId)) : null;
  };
  return { drafts, failed, landed, edit, retry, saveAll, flush: () => queue.flush() };
}
