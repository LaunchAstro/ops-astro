// SPDX-License-Identifier: AGPL-3.0-only
//
// Submitting the brand voice questionnaire (#3814): only what is on the page goes in, so a
// submit waits for every answer to be saved and stops, saying which, when one is not. A question
// where the person has still to choose between two answers stops it too, by name (#3986).

import { useRef, useState } from 'react';
import { VOICE_V5 } from '../../../../../packages/core-records/src/voice/definition.ts';
import {
  voiceQuestion,
  type VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { settle, type Settlement } from '../../records/use-command.ts';
import { holding, type Held } from '../task/held-operations.ts';
import { chooseWords } from '../website-onboarding/newer-answers.ts';
import { sectionTitle } from './labels.ts';
import type { VoiceSaves } from './use-voice-saves.ts';

interface Submitting {
  readonly busy: boolean;
  readonly failure: string | null;
  readonly submit: () => void;
}

/** The questions whose answers did not save, by their words and section. */
function unsavedWords(codes: readonly string[]): string {
  const named = codes.map((code) => {
    const section = VOICE_V5.sections.find((each) => each.questionCodes.includes(code));
    const prompt = voiceQuestion(VOICE_V5, code)?.prompt ?? code;
    return section === undefined ? `“${prompt}”` : `“${prompt}” in ${sectionTitle(section.title)}`;
  });
  return named.length === 1
    ? `This answer is not saved: ${named.join('')}. Open it, press Try again, then submit.`
    : `These answers are not saved: ${named.join('; ')}. Open each, press Try again, then submit.`;
}

/**
 * The ids of submits not yet answered, for one person at one client. Held above the form's read,
 * so a read that fails and takes the form off the page never takes them (#3926).
 */
export function useSubmitHold(owner: string): Held {
  const hold = useRef<{ readonly owner: string; readonly ids: Held }>({ owner, ids: {} });
  if (hold.current.owner !== owner) hold.current = { owner, ids: {} };
  return hold.current.ids;
}

/**
 * Lets go of the ids held beside `own` when it was sent (`earlier`). Once a submit is stored, or
 * may be, an older one is no longer the newest on record, so its answers sent again are a new
 * submission, never a replay of the old one (#3919). An id minted since stays.
 */
export function letOlderGo(held: Held, earlier: Held, own: string): void {
  for (const [key, id] of Object.entries(earlier))
    if (id !== own && held[key] === id) held[key] = undefined;
}

/**
 * What an answer does to the held ids. One that landed lets go of its own and of every older one;
 * a lost one may have landed, so it keeps its own and lets the older ones go. "Too busy" is said
 * before the server looks the id up, so it says nothing of an earlier press and keeps them all.
 * Any other refusal ends its own alone.
 */
function settleHeld(
  held: Held,
  earlier: Held,
  own: ReturnType<typeof holding>,
  sent: Settlement,
): void {
  if (sent.kind === 'ok' || sent.kind === 'unknown') letOlderGo(held, earlier, own.id);
  else if (sent.refusal.code === 'QUOTA_EXCEEDED') return;
  own.settle(sent.kind);
}

/**
 * Saves every answer this tab holds, then submits; one that will not save stops it, by name. A
 * submit whose answer was lost keeps its operation id while the answers are the same, so pressing
 * again is one submission; one that lands reads the questionnaire again.
 */
export function useSubmit(
  form: {
    readonly client: OperationsClient;
    readonly clientId: string;
    readonly reload: () => void;
    readonly submitHold: Held;
  },
  answers: VoiceAnswers,
  saveAll: VoiceSaves['saveAll'],
  undecided: VoiceSaves['undecided'] = () => [],
): Submitting {
  const { client, clientId, reload, submitHold } = form;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The last press stopped at an open choice: said until the last one is made.
  const [stopped, setStopped] = useState(false);
  const run = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    setStopped(false);
    const unsaved = await saveAll();
    if (unsaved === null || unsaved.length > 0) {
      setBusy(false);
      if (unsaved !== null && undecided().length > 0) setStopped(true);
      else setFailure(unsaved === null ? null : unsavedWords(unsaved));
      return;
    }
    const words = Object.entries(answers)
      .map(([code, { main, followup, note }]) => [code, main, followup, note])
      .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])));
    const hold = holding(submitHold, 'questionnaire.submit', [clientId, words], () =>
      client.newOperationId(),
    );
    const earlier = { ...submitHold };
    const sent = settle(
      await client.mutate('questionnaire.submit', { clientId }, { operationId: hold.id }),
    );
    settleHeld(submitHold, earlier, hold, sent);
    setBusy(false);
    setFailure(sent.kind === 'ok' ? null : sent.because);
    if (sent.kind === 'ok') reload();
  };
  const choose = stopped ? chooseWords(VOICE_V5, undecided(), sectionTitle) : null;
  return { busy, failure: failure ?? choose, submit: () => void run() };
}
