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
//
// A waiting answer never goes by itself over a different one a read has brought since, as in the
// website form (`newer-answers.ts`, #3986): it is held, sign-out included, until the person
// chooses. Keeping theirs saves it once; taking the other sends nothing. Signing out names its
// question first, as its words would go (`leaving.tsx`, #3988).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VoiceDefinition } from '../../../../../packages/core-records/src/voice/definition.ts';
import type { VoiceAnswer } from '../../../../../packages/core-records/src/voice/rules.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { draftStore, type Drafts, type DraftStore } from './drafts.ts';
import { inTurn, VoiceSaveQueue, type Save } from './save-queue.ts';
import { registerPendingWrites } from '../../session/pending-writes.ts';
import { sessionGeneration } from '../../session/token.ts';
import { NO_ANSWER } from '../website-onboarding/drafts.ts';
import {
  NewerAnswers,
  questionWords,
  type Landed,
  type SavedRead,
  type Waiting,
} from '../website-onboarding/newer-answers.ts';
import { sectionTitle } from './labels.ts';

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
  /** Somebody else's answer to each question whose waiting answer the person must choose about. */
  readonly choices: ReadonlyMap<string, VoiceAnswer>;
  /** `choices` as they stand now, for a press that has waited since it was drawn. */
  readonly undecided: () => readonly string[];
  /** Saves the waiting answer over somebody else's, once. */
  readonly keep: (code: string) => void;
  /** Puts the waiting answer away for somebody else's. */
  readonly take: (code: string) => void;
}

let moments = 0;
/** The next number of this tab's count: what came first, whatever the clock says. */
export const moment = (): number => {
  moments += 1;
  return moments;
};

interface Options {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly version: string;
  readonly storage: Storage | null;
  /** False for a preview, an archived client or another version: nothing is sent. */
  readonly enabled: boolean;
  /** The saved answers as last read, for telling somebody else's from the one typed over. */
  readonly read?: SavedRead | null;
  /** The questions, so that ticks are compared in any order. */
  readonly definition?: VoiceDefinition;
}

/** The answers waiting here; one that does not say what it was typed over counts as over nothing. */
const waitingIn = (store: DraftStore, clientId: string): ReadonlyMap<string, Waiting> =>
  new Map(
    Object.entries(store.of(clientId)).map(([code, answer]) => {
      const over = store.over(clientId, code);
      return [code, { answer, over: over.length === 0 ? [NO_ANSWER] : over }];
    }),
  );

const without = (map: ReadonlyMap<string, string>, code: string): ReadonlyMap<string, string> =>
  new Map([...map].filter(([held]) => held !== code));

function useQueue(
  options: Options,
  store: DraftStore,
  save: Save,
  latest: ReadonlyMap<string, number>,
  newer: NewerAnswers,
): VoiceSaveQueue {
  const { client, clientId, version, enabled, definition } = options;
  const queue = useMemo(() => new VoiceSaveQueue(save, store.current), [store, clientId, version]);
  queue.save = save;
  useEffect(() => {
    queue.active = true;
    return () => {
      queue.active = false;
      queue.stop();
    };
  }, [queue]);
  useEffect(() => {
    const drafts = (): Drafts => (enabled && store.current() ? store.of(clientId) : {});
    const undecided = (code: string): boolean => newer.standing(code) !== undefined;
    return registerPendingWrites(
      client,
      () =>
        queue.capture(
          new Map(
            Object.entries(drafts()).map(([code, answer]) => [
              code,
              { answer, edit: latest.get(code) ?? 0 },
            ]),
          ),
          undecided,
        ),
      () => {
        const codes = Object.keys(drafts()).filter((code) => undecided(code));
        return definition === undefined ? codes : questionWords(definition, codes, sectionTitle);
      },
    );
  }, [client, clientId, enabled, latest, newer, queue, store, definition]);
  return queue;
}

function useDraftStore({ storage, client }: Options): DraftStore {
  const generation = sessionGeneration();
  return useMemo(
    () => draftStore(storage, client.businessKey),
    [storage, client.businessKey, generation],
  );
}

// oxlint-disable-next-line max-lines-per-function -- one client's queue, its drafts and its choices
export function useVoiceSaves(options: Options): VoiceSaves {
  const { client, clientId, version, enabled, definition, read = null } = options;
  const store = useDraftStore(options);
  const [drafts, setDrafts] = useState<Drafts>(() => store.of(clientId));
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(
    () => new Map(Object.keys(store.of(clientId)).map((code) => [code, KEPT_IN_BROWSER])),
  );
  const [landed, setLanded] = useState<ReadonlyMap<string, Landed>>(() => new Map());
  // The newest edit's number, by question. Only the save of the newest edit speaks: an older
  // one, landed or lost, leaves the draft and the message to the edit typed after it.
  const latest = useRef(new Map<string, number>());
  const newer = useMemo(
    () => new NewerAnswers(() => waitingIn(store, clientId), definition),
    [store, clientId, definition],
  );
  if (read !== null) newer.learn(read);
  // The questions whose save came due while a choice stood open.
  const owed = useRef(new Set<string>());
  const save = useCallback<Save>(
    async (code, queued, signal) => {
      const body = { clientId, version, questionCode: code, value: queued.answer };
      const result = await inTurn(client, `${clientId} ${code}`, async () => {
        // The wait for an earlier page's save may have outlasted this session, or its drain.
        if (signal === undefined ? !store.current() : signal.aborted) return null;
        // A drain holds only what `capture` let through; the page asks again as each one goes.
        if (signal === undefined) {
          const held = waitingIn(store, clientId).get(code);
          if (held === undefined) return null;
          if (newer.standing(code) !== undefined) {
            owed.current.add(code);
            return null;
          }
          const { over } = newer.sent(code, { ...held, answer: queued.answer });
          store.setOver(clientId, code, over);
        }
        newer.out.add(code);
        try {
          return await client.mutate('questionnaire.answer', body);
        } finally {
          newer.out.delete(code);
        }
      });
      if (result === null || !store.current()) return;
      const lost = isRefusal(result) || isUnavailable(result);
      const newest = queued.edit === (latest.current.get(code) ?? 0);
      if (!lost) {
        const own = { answer: queued.answer, at: moment() };
        newer.landed(code, own);
        setLanded((map) => new Map(map).set(code, own));
        // Typed on since: what waits now is over the answer that has just landed.
        if (!newest) store.setOver(clientId, code, [queued.answer]);
      }
      if (!newest) return;
      if (lost) {
        setFailed((map) =>
          new Map(map).set(code, store.keptInTab(clientId, code) ? KEPT_IN_BROWSER : KEPT_ON_PAGE),
        );
        return;
      }
      store.drop(clientId, code, queued.answer);
      newer.settle(code);
      setDrafts(store.of(clientId));
      setFailed((map) => without(map, code));
    },
    [client, clientId, version, store, newer],
  );
  const queue = useQueue(options, store, save, latest.current, newer);
  const edit = useCallback(
    (code: string, answer: VoiceAnswer): void => {
      if (!enabled || !store.current()) return;
      const number = (latest.current.get(code) ?? 0) + 1;
      latest.current.set(code, number);
      const held = store.of(clientId)[code] !== undefined;
      store.put(clientId, code, answer, held ? undefined : [newer.saved(code)]);
      setDrafts(store.of(clientId));
      queue.schedule(code, { answer, edit: number });
    },
    [enabled, store, clientId, queue, newer],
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
  const asked = read?.asked;
  useEffect(() => {
    for (const code of owed.current) {
      if (newer.standing(code) !== undefined) continue;
      owed.current.delete(code);
      retry(code);
    }
  }, [asked, newer, retry]);
  const choose = (code: string, keep: boolean): void => {
    const theirs = newer.asked(code);
    const held = store.of(clientId)[code];
    if (!enabled || !store.current() || theirs === undefined || held === undefined) return;
    newer.settle(code);
    owed.current.delete(code);
    setFailed((map) => without(map, code));
    if (keep) {
      store.setOver(clientId, code, [theirs]);
      retry(code);
      return;
    }
    queue.forget(code);
    store.drop(clientId, code, held);
    setDrafts(store.of(clientId));
  };
  const undecided = (): readonly string[] =>
    Object.keys(enabled ? store.of(clientId) : {}).filter(
      (code) => newer.asked(code) !== undefined,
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
  const choices = new Map(
    undecided().flatMap((code) => {
      const theirs = newer.asked(code);
      return theirs === undefined ? [] : [[code, theirs] as const];
    }),
  );
  return {
    drafts,
    // Trying again would send nothing while the choice stands open.
    failed: new Map([...failed].filter(([code]) => !choices.has(code))),
    landed,
    choices,
    undecided,
    edit,
    keep: (code) => choose(code, true),
    take: (code) => choose(code, false),
    retry,
    saveAll,
    flush: () => queue.flush(),
  };
}
